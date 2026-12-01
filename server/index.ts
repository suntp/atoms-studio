import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { catalog, config, PublicError, resolveModel } from './config.ts';
import { createWorker } from './agent.ts';
import { Store } from './store.ts';
import type { Json, ModelChoice } from '../shared/types.ts';

process.umask(0o077);
const db = new Store(),
  worker = await createWorker(db);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
const dev = process.argv.includes('--dev');
const http = createServer(app);
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':
      "frame-ancestors 'none'; frame-src 'self' about:; object-src 'none'; base-uri 'self'",
  });
  next();
});
app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.use(
  '/api',
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method)) {
      let originOk = true;
      if (req.headers.origin) {
        try {
          originOk = new URL(req.headers.origin).host === req.get('host');
        } catch {
          originOk = false;
        }
      }
      if (!originOk || req.get('sec-fetch-site') === 'cross-site')
        return next(new PublicError(403, '请求来源不匹配。'));
      if (!req.is('application/json')) return next(new PublicError(415, '请发送 JSON 数据。'));
    }
    next();
  },
  express.json({ limit: '70kb', strict: true }),
);
function visitor(req: Request, res: Response) {
  const cookieName = 'atoms_sid=';
  const raw = req.headers.cookie
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(cookieName))
    ?.slice(cookieName.length);
  const session = db.visitor(raw);
  if (session.token)
    res.cookie('atoms_sid', session.token, {
      httpOnly: true,
      secure: req.secure || !!process.env.RAILWAY_ENVIRONMENT_ID,
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 86400_000,
    });
  return session.id;
}
function textField(value: unknown, max: number, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new PublicError(400, `${label}需要 1–${max} 个字符。`);
  return value.trim();
}
app.get('/api/models', (_req, res) => res.json(catalog()));
app.get('/api/projects', (req, res) => res.json({ projects: db.projects(visitor(req, res)) }));
app.post('/api/projects', (req, res) => {
  const title = textField(req.body?.title ?? '未命名应用', 80, '项目名');
  res.status(201).json(db.createProject(visitor(req, res), title));
});
app.get('/api/projects/:id', (req, res) => res.json(db.detail(visitor(req, res), req.params.id)));
app.post('/api/projects/:id/runs', (req, res) => {
  const v = visitor(req, res),
    b = req.body ?? {};
  const requestId = textField(b.clientRequestId, 80, '请求标识'),
    prompt = textField(b.prompt, 3000, '需求');
  if (b.baseVersionId !== null && typeof b.baseVersionId !== 'string')
    throw new PublicError(400, '缺少基线版本。');
  const choice = textField(b.modelChoice ?? 'default', 60, '模型') as ModelChoice;
  const id = db.admit(v, req.params.id, {
    requestId,
    baseId: b.baseVersionId,
    choice,
    model: resolveModel(choice),
    prompt,
  });
  worker.wake();
  res.status(202).json({ runId: id, status: db.run(v, id).status });
});
app.get('/api/runs/:id', (req, res) => res.json(db.run(visitor(req, res), req.params.id)));
app.get('/api/versions/:id', (req, res) => res.json(db.version(visitor(req, res), req.params.id)));
app.put('/api/versions/:id/state', (req, res) => {
  const b = req.body ?? {};
  if (!Object.hasOwn(b, 'value') || !Number.isSafeInteger(b.expectedRev) || b.expectedRev < 0)
    throw new PublicError(400, '无效的数据版本。');
  res.json(db.saveState(visitor(req, res), req.params.id, b.value as Json, b.expectedRev));
});
app.use('/api', (_req, _res, next) => next(new PublicError(404, '找不到接口。')));
if (dev) {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({
    server: { middlewareMode: true, hmr: { server: http } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  const dist = resolve('dist');
  if (!existsSync(resolve(dist, 'index.html')))
    throw new Error('Run npm run build before starting the production server.');
  app.use(express.static(dist, { index: false }));
  app.get(['/', '/project/:id'], (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status =
    err instanceof PublicError
      ? err.status
      : typeof err === 'object' && err && 'status' in err && [400, 413].includes(Number(err.status))
        ? Number(err.status)
        : 500;
  if (status === 500)
    console.error('Unhandled request error', err instanceof Error ? err.name : 'unknown');
  res
    .status(status)
    .json({
      error:
        err instanceof PublicError
          ? err.message
          : status === 413
            ? '数据量过大。'
            : status === 400
              ? 'JSON 格式无效。'
              : '服务暂时无法处理这次请求。',
    });
});
http.listen(config.port, config.host, () =>
  console.log(`Atoms Studio listening on ${config.host}:${config.port}`),
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  http.close();
  http.closeIdleConnections();
  await worker.close();
  db.close();
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
