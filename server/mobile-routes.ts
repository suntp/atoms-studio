import type { Express, Request, Response } from 'express';
import type { Store } from './store.ts';
import { isUuid } from './mobile.ts';
import { PublicError } from './config.ts';
import type { PhoneTurn } from '../shared/mobile.ts';
export function registerMobile(
  app: Express,
  db: Store,
  visitor: (q: Request, s: Response) => string,
  wake: () => void,
) {
  const m = db.mobile;
  app.get('/api/projects/:p/mobile', (q, s) =>
    s.json(
      m.desktop(
        visitor(q, s),
        q.params.p,
        typeof q.query.version === 'string' ? q.query.version : undefined,
      ),
    ),
  );
  app.post('/api/projects/:p/mobile', (q, s) =>
    s
      .status(201)
      .json(db.transaction(() => m.issue(visitor(q, s), q.params.p, q.body?.requestId, q.body?.secret))),
  );
  app.put('/api/projects/:p/mobile/:id', (q, s) => {
    const owner = visitor(q, s),
      { p, id } = q.params;
    if (q.body?.action === 'end') return s.json(m.revoke(owner, p, id));
    if (q.body?.action !== 'approve') throw new PublicError(400, '未知配对操作。');
    s.json(db.transaction(() => m.approve(owner, p, id, q.body.code, q.body.permission)));
  });
  app.get('/api/mobile/:id', (q, s) => s.json(m.status(visitor(q, s), q.params.id)));
  app.post('/api/mobile/:id/claim', (q, s) =>
    s.json(db.transaction(() => m.claim(visitor(q, s), q.params.id, q.body?.secret))),
  );
  app.get('/api/mobile/:id/turns', (q, s) => {
    const g = m.granted(visitor(q, s), q.params.id);
    const turns: PhoneTurn[] = db
      .runHistory(g.owner, g.project)
      .items.slice(-12)
      .map((r) => ({
        id: r.id,
        prompt: r.prompt,
        status: r.status,
        waiting: r.waiting,
        summary: r.summary,
        liveText: r.liveText,
        reportBody: r.reportBody,
        error: r.error,
        question: r.question,
        sources: r.sources,
        finishedAt: r.finishedAt,
        progress: r.trace.at(-1)?.label ?? '',
      }));
    s.json(turns);
  });
  app.get('/api/mobile/:id/preview', (q, s) => {
    const g = m.granted(visitor(q, s), q.params.id);
    if (!g.versionId) throw new PublicError(404, '项目还没有预览版本。');
    const v = db.version(g.owner, g.versionId);
    s.json({
      ...v,
      artifact: { ...v.artifact, source: { files: [], edits: v.artifact.source?.edits ?? [] } },
    });
  });
  app.post('/api/mobile/:id/messages', (q, s) => {
    const phone = visitor(q, s),
      body = q.body ?? {};
    if (
      !isUuid(body.requestId) ||
      typeof body.text !== 'string' ||
      !body.text.trim() ||
      body.text.trim().length > 3000 ||
      !(body.baseId === null || isUuid(body.baseId))
    )
      throw new PublicError(400, '请填写 1–3000 字的消息。');
    const result = db.transaction(() => {
      const g = m.granted(phone, q.params.id, true);
      const { runId, fresh } = db.admitProjectMessage(g.owner, g.project, {
        requestId: 'mobile:' + g.id + ':' + body.requestId,
        baseId: body.baseId,
        prompt: body.text.trim(),
        timeZone: body.zone ?? 'UTC',
      });
      if (fresh) m.touch(g.id);
      return { runId };
    });
    wake();
    s.status(202).json(result);
  });
  app.put('/api/mobile/:id/review', (q, s) =>
    s.json(db.transaction(() => m.record(visitor(q, s), q.params.id, q.body ?? {}))),
  );
}
