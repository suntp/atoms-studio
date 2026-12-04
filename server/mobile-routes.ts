import type { Express, Request, Response } from 'express';
import type { Store } from './store.ts';
import { isUuid } from './mobile.ts';
import { PublicError } from './config.ts';
import type { PhoneTurn } from '../shared/mobile.ts';
export function registerMobile(
  app: Express,
  db: Store,
  visitor: (req: Request, res: Response) => string,
  wake: () => void,
) {
  const access = db.mobile;
  app.get('/api/projects/:p/mobile', (req, res) =>
    res.json(
      access.desktop(
        visitor(req, res),
        req.params.p,
        typeof req.query.version === 'string' ? req.query.version : undefined,
      ),
    ),
  );
  app.post('/api/projects/:p/mobile', (req, res) =>
    res
      .status(201)
      .json(
        db.transaction(() =>
          access.issue(visitor(req, res), req.params.p, req.body?.requestId, req.body?.secret),
        ),
      ),
  );
  app.put('/api/projects/:p/mobile/:id', (req, res) => {
    const owner = visitor(req, res),
      { p, id } = req.params;
    if (req.body?.action === 'end') return res.json(access.revoke(owner, p, id));
    if (req.body?.action !== 'approve') throw new PublicError(400, '未知配对操作。');
    res.json(db.transaction(() => access.approve(owner, p, id, req.body.code, req.body.permission)));
  });
  app.get('/api/mobile/:id', (req, res) => {
    const phone = visitor(req, res),
      status = access.status(phone, req.params.id);
    if (status.phase === 'active')
      status.revisionTask = db.revisions.latest(access.granted(phone, req.params.id).project);
    res.json(status);
  });
  app.post('/api/mobile/:id/claim', (req, res) =>
    res.json(db.transaction(() => access.claim(visitor(req, res), req.params.id, req.body?.secret))),
  );
  app.get('/api/mobile/:id/turns', (req, res) => {
    const grant = access.granted(visitor(req, res), req.params.id);
    const turns: PhoneTurn[] = db
      .runHistory(grant.owner, grant.project)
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
        agent: r.agent,
        guidance: r.guidance,
        progress: r.trace.at(-1)?.label ?? '',
      }));
    res.json(turns);
  });
  app.get('/api/mobile/:id/preview', (req, res) => {
    const grant = access.granted(visitor(req, res), req.params.id);
    if (!grant.versionId) throw new PublicError(404, '项目还没有预览版本。');
    const v = db.version(grant.owner, grant.versionId);
    res.json({
      ...v,
      artifact: {
        ...db.renderableArtifact(v.artifact),
        source: { files: [], edits: v.artifact.source?.edits ?? [] },
      },
    });
  });
  app.post('/api/mobile/:id/messages', (req, res) => {
    const phone = visitor(req, res),
      body = req.body ?? {};
    if (
      !isUuid(body.requestId) ||
      typeof body.text !== 'string' ||
      !body.text.trim() ||
      body.text.trim().length > 3000 ||
      !(body.baseId === null || isUuid(body.baseId))
    )
      throw new PublicError(400, '请填写 1–3000 字的消息。');
    const result = db.transaction(() => {
      const grant = access.granted(phone, req.params.id, true);
      if (body.steerRunId !== undefined) {
        if (!isUuid(body.steerRunId)) throw new PublicError(400, '无效的当前任务。');
        const result = db.guidance.accept(
          db,
          grant.owner,
          grant.project,
          body.steerRunId,
          'mobile:' + grant.id + ':' + body.requestId,
          body.text.trim(),
        );
        if (result.fresh) access.touch(grant.id);
        return { runId: result.runId };
      }
      const { runId, fresh } = db.admitProjectMessage(grant.owner, grant.project, {
        requestId: 'mobile:' + grant.id + ':' + body.requestId,
        baseId: body.baseId,
        prompt: body.text.trim(),
        timeZone: body.zone ?? 'UTC',
      });
      if (fresh) access.touch(grant.id);
      return { runId };
    });
    wake();
    res.status(202).json(result);
  });
  app.put('/api/mobile/:id/review', (req, res) => {
    const result = db.revisions.submit(db, visitor(req, res), req.params.id, req.body ?? {});
    wake();
    res.json(result);
  });
}
