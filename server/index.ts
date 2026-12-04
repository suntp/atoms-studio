import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { catalog, config, PublicError, resolveModel } from './config.ts';
import { createWorker } from './agent.ts';
import { initialRequest } from './routing-context.ts';
import { pluginIndex, skillIndex } from './skills.ts';
import { Store } from './store.ts';
import { marketRepo, catalogEntries, remoteDocs } from './market.ts';
import { registerMobile } from './mobile-routes.ts';
import { startScheduler } from './scheduler.ts';
import { runTerminal } from './terminal.ts';
import { terminal } from '../shared/types.ts';
import type { PluginId } from '../shared/workbench.ts';
import type { Json, ModelChoice } from '../shared/types.ts';

process.umask(0o077);
const db = new Store(),
  worker = await createWorker(db);
const scheduler = startScheduler(db, worker.wake);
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
  express.json({ limit: '6mb', strict: true }),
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
registerMobile(app, db, visitor, worker.wake);
app.get('/api/models', (_req, res) => res.json(catalog()));
app.get('/api/bootstrap', (req, res) => {
  const owner = visitor(req, res),
    prefs = db.workspace.preferences(owner);
  res.json({
    projects: db.projects(owner),
    catalog: { ...catalog(), defaultId: prefs.defaultModel },
    prefs,
    initialContext: db.contextMeter(null, prefs, prefs.defaultModel),
  });
});
app.get('/api/context/initial', (req, res) => {
  const prefs = db.workspace.preferences(visitor(req, res)),
    skills = prefs.skills ?? [];
  res.json({
    sample:
      '新会话的首轮输入示例，包含模型可见的完整消息、工具定义和路由设置。使用当前访客已保存的偏好，运行编号和用户消息为示例值。',
    plugins: pluginIndex(prefs.installed).map(({ name, description, filePath }) => ({
      name,
      description,
      location: filePath,
    })),
    skills: skillIndex(skills, prefs.installed)
      .filter((s) => !s.disableModelInvocation)
      .map(({ name, description }) => ({ name, description })),
    request: initialRequest(db, prefs.defaultModel, prefs.installed, skills, '做一个读书清单网页'),
  });
});
app.get('/api/settings', (req, res) => res.json(db.workspace.preferences(visitor(req, res))));
app.put('/api/settings', (req, res) => res.json(db.workspace.savePreferences(visitor(req, res), req.body)));
app.get('/api/usage', (req, res) => res.json(db.workspace.usage(visitor(req, res))));
app.get('/api/market', (req, res) => res.json(db.workspace.market.shelf(visitor(req, res))));
app.get('/api/market/catalog', async (req, res) => {
  const owner = visitor(req, res),
    repo = marketRepo(req.query.repo);
  db.workspace.market.requireSource(owner, repo);
  res.json(await catalogEntries(repo));
});
app.put('/api/market/sources', async (req, res) => {
  const owner = visitor(req, res),
    repo = marketRepo(req.body?.repo);
  if (typeof req.body?.enabled !== 'boolean') throw new PublicError(400, '请选择市场状态。');
  if (req.body.enabled) await catalogEntries(repo);
  db.workspace.market.source(owner, repo, req.body.enabled);
  res.json(db.workspace.market.shelf(owner));
});
app.get('/api/market/documents', async (req, res) => {
  const owner = visitor(req, res),
    repo = marketRepo(req.query.repo);
  db.workspace.market.requireSource(owner, repo);
  res.json(await remoteDocs(repo, textField(req.query.plugin, 100, '插件名')));
});
app.put('/api/market/install', async (req, res) => {
  const owner = visitor(req, res),
    repo = marketRepo(req.body?.repo);
  db.workspace.market.requireSource(owner, repo);
  const plugin = textField(req.body.plugin, 100, '插件名'),
    docs = await remoteDocs(repo, plugin),
    doc = docs.find((d) => d.id === req.body.id);
  if (!doc) throw new PublicError(404, '未找到所选技能。');
  db.workspace.market.requireSource(owner, repo);
  db.workspace.market.save(owner, doc, repo + '/' + plugin);
  res.json(db.workspace.market.shelf(owner));
});
app.put('/api/market/custom', (req, res) => {
  const owner = visitor(req, res);
  db.workspace.market.save(owner, req.body, 'custom');
  res.json(db.workspace.market.shelf(owner));
});
app.put('/api/market/skills/:id', (req, res) => {
  const owner = visitor(req, res);
  db.workspace.market.change(owner, req.params.id, req.body?.action);
  res.json(db.workspace.market.shelf(owner));
});
app.get('/api/schedule-notices', (req, res) => res.json(db.workspace.scheduleNotices(visitor(req, res))));
app.get('/api/schedules', (req, res) => res.json(db.workspace.schedules(visitor(req, res))));
app.post('/api/schedules', (req, res) => {
  const owner = visitor(req, res);
  if (
    !req.body ||
    (req.body.target !== 'new' && typeof req.body.projectId !== 'string') ||
    typeof req.body.prompt !== 'string'
  )
    throw new PublicError(400, '请填写任务和所属项目。');
  db.workspace.schedule(
    owner,
    req.body,
    req.body.requestId ? textField(req.body.requestId, 90, '请求标识') : undefined,
  );
  res.status(201).json(db.workspace.schedules(owner));
});
app.put('/api/schedules/:id', (req, res) => {
  const owner = visitor(req, res),
    action = req.body?.action;
  if (!['pause', 'resume', 'delete'].includes(action)) throw new PublicError(400, '未知的定时操作。');
  db.workspace.changeSchedule(owner, req.params.id, action);
  res.json(db.workspace.schedules(owner));
});
app.get('/api/projects', (req, res) => res.json({ projects: db.projects(visitor(req, res)) }));
app.post('/api/projects', (req, res) => {
  const title = textField(req.body?.title ?? '未命名应用', 80, '项目名');
  res
    .status(201)
    .json(
      db.createProject(
        visitor(req, res),
        title,
        req.body?.requestId ? textField(req.body.requestId, 90, '请求标识') : undefined,
      ),
    );
});
app.get('/api/projects/:id', (req, res) => res.json(db.detail(visitor(req, res), req.params.id)));
app.get('/api/projects/:id/turns', (req, res) =>
  res.json(db.runHistory(visitor(req, res), req.params.id, String(req.query.before ?? ''))),
);
app.get('/api/projects/:id/versions', (req, res) =>
  res.json(db.versionHistory(visitor(req, res), req.params.id, String(req.query.before ?? ''))),
);
app.post('/api/projects/:id/runs/:run/guidance', (req, res) => {
  const b = req.body ?? {};
  const result = db.guidance.accept(
    db,
    visitor(req, res),
    req.params.id,
    req.params.run,
    textField(b.clientRequestId, 80, '请求标识'),
    textField(b.prompt, 3000, '消息'),
    b.uploads,
  );
  worker.wake();
  res.status(202).json(result);
});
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
    model: resolveModel(choice, db.workspace.preferences(v).defaultModel),
    prompt,
    uploads: b.uploads,
    enqueue: b.enqueue === true,
    followLatest: b.followLatest === true,
    outputMode: b.outputMode,
    timeZone: b.timeZone,
  });
  worker.wake();
  res.status(202).json({ runId: id, status: db.run(v, id).status });
});
app.get('/api/runs/:id', (req, res) => res.json(db.run(visitor(req, res), req.params.id)));
app.get('/api/runs/:id/stream', (req, res) => {
  const owner = visitor(req, res),
    id = req.params.id;
  db.run(owner, id);
  if (db.events.listenerCount(id) >= 12) throw new PublicError(429, '会话连接过多。');
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  let closed = false,
    last = -1,
    pending: ReturnType<typeof setImmediate> | undefined;
  const send = () => {
    pending = undefined;
    if (closed || res.destroyed || res.writableNeedDrain) return;
    const run = db.run(owner, id);
    if (run.revision !== last || terminal(run.status)) {
      last = run.revision;
      res.write(
        `id: ${last}\nevent: snapshot\ndata: ${JSON.stringify({ ...run, context: db.contextMeter(run.projectId, db.workspace.preferences(owner), run.model) })}\n\n`,
      );
    }
    if (terminal(run.status)) res.end();
  };
  const notify = () => {
    if (!pending && !closed) pending = setImmediate(send);
  };
  db.events.on(id, notify);
  res.on('drain', notify);
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableNeedDrain) res.write(': connected\n\n');
  }, 12000);
  res.once('close', () => {
    closed = true;
    clearInterval(heartbeat);
    if (pending) clearImmediate(pending);
    db.events.off(id, notify);
    res.off('drain', notify);
  });
  send();
});
function projectPlugin(req: Request, res: Response, id: string, plugin: PluginId) {
  const owner = visitor(req, res);
  db.project(owner, id);
  if (!db.workspace.preferences(owner).installed.includes(plugin))
    throw new PublicError(409, '请在插件市场启用该插件。');
  return owner;
}
app.get('/api/projects/:id/files', (req, res) => {
  projectPlugin(req, res, req.params.id, 'files');
  res.json(db.workspace.files(req.params.id));
});
app.get('/api/projects/:id/file', (req, res) => {
  projectPlugin(req, res, req.params.id, 'files');
  res.json({ text: db.workspace.read(req.params.id, String(req.query.path ?? '')) });
});
app.put('/api/projects/:id/file', (req, res) => {
  projectPlugin(req, res, req.params.id, 'files');
  res.json(db.workspace.write(req.params.id, req.body?.path, req.body?.text));
});
app.post('/api/projects/:id/terminal', (req, res) => {
  projectPlugin(req, res, req.params.id, 'terminal');
  res.json(runTerminal(db.workspace, req.params.id, req.body?.command));
});
app.put('/api/versions/:id/inspection', (req, res) => {
  const owner = visitor(req, res);
  db.version(owner, req.params.id);
  if (!db.workspace.preferences(owner).installed.includes('inspection'))
    throw new PublicError(409, '请启用 UI 渲染检查。');
  res.json(db.workspace.audit(req.params.id, req.body));
});
app.get('/api/versions/:id', (req, res) => {
  const version = db.version(visitor(req, res), req.params.id);
  res.json({ ...version, artifact: db.renderableArtifact(version.artifact) });
});
app.post('/api/versions/:id/edits', (req, res) => {
  const id = db.editPreview(
    visitor(req, res),
    req.params.id,
    textField(req.body?.requestId, 80, '请求标识'),
    req.body?.edits,
  );
  res.status(201).json({ versionId: id });
});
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
  app.get(['/', '/project/:id', '/connect/:id'], (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status =
    err instanceof PublicError
      ? err.status
      : typeof err === 'object' && err && 'status' in err && [400, 413].includes(Number(err.status))
        ? Number(err.status)
        : 500;
  if (status === 500) console.error('Unhandled request error', err instanceof Error ? err.name : 'unknown');
  res.status(status).json({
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
  scheduler.close();
  http.close();
  http.closeIdleConnections();
  await worker.close();
  db.close();
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
