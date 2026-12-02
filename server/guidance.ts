import type { DatabaseSync } from 'node:sqlite';
import type { Upload } from '../shared/workbench.ts';
import type { Guidance } from '../shared/types.ts';
import { config, PublicError } from './config.ts';
import { searchMode } from './prompt.ts';
import { uploadsOf } from './workspace-data.ts';
import type { Store, Work } from './store.ts';

export const pendingInstruction =
  'New user guidance arrived. Check the updated request before producing a result.';
export class RunGuidance {
  constructor(private sql: DatabaseSync) {}
  notes(run: string): Guidance[] {
    return this.sql
      .prepare(
        `SELECT id,prompt,received_at AS at,first_attempt AS attempt,
      (SELECT json_group_array(json_extract(value,'$.name')) FROM json_each(g.uploads_json)) AS files
      FROM run_guidance g WHERE run_id=? ORDER BY id`,
      )
      .all(run)
      .map((row) => ({ ...row, files: JSON.parse(String(row.files)) }) as Guidance);
  }
  pending(run: string) {
    return !!this.sql
      .prepare('SELECT 1 FROM run_guidance WHERE run_id=? AND first_attempt IS NULL LIMIT 1')
      .get(run);
  }
  requireCurrent(run: string) {
    if (this.pending(run)) throw new Error(pendingInstruction);
  }
  accept(
    db: Store,
    owner: string,
    project: string,
    run: string,
    key: string,
    prompt: string,
    rawFiles?: unknown,
  ) {
    return db.transaction(() => {
      db.project(owner, project);
      const target = this.sql
        .prepare(
          'SELECT waiting,drained,status,profile_json AS profile FROM runs WHERE project_id=? AND id=?',
        )
        .get(project, run);
      if (!target) throw new PublicError(404, '找不到这项任务。');
      const files = uploadsOf(rawFiles),
        encoded = JSON.stringify(files);
      const old = this.sql
        .prepare('SELECT prompt,uploads_json FROM run_guidance WHERE run_id=? AND request_id=?')
        .get(run, key);
      if (old) {
        if (old.prompt !== prompt || old.uploads_json !== encoded)
          throw new PublicError(409, '这次补充消息的内容已改变，请重新发送。');
        return { runId: run, fresh: false };
      }
      if (!files.length) {
        const previous = this.sql
          .prepare('SELECT id,user_prompt FROM runs WHERE project_id=? AND client_request_id=?')
          .get(project, key);
        if (previous) {
          if (previous.user_prompt !== prompt) throw new PublicError(409, '此消息标识已经用于其他内容。');
          return { runId: String(previous.id), fresh: false };
        }
        const snapshot = db.history.lookup(project, prompt, run);
        if (snapshot) {
          const original = db.run(owner, run);
          return {
            runId: db.statusReply(project, key, original.baseId, 'default', original.model, prompt, snapshot),
            fresh: true,
          };
        }
      }
      if (
        target.drained ||
        target.waiting ||
        ['failed', 'succeeded', 'interrupted'].includes(String(target.status))
      )
        throw new PublicError(409, '这项任务已结束或尚未开始。草稿已保留，可以发送为下一条消息。');
      const calls = this.sql.prepare('SELECT count(*) AS n FROM run_attempts WHERE run_id=?').get(run)!;
      if (Number(calls.n) + 2 > config.maxCalls)
        throw new PublicError(409, '当前任务剩余模型步数不足以处理新的补充，请将消息加入队列。');
      if (files.length) {
        if (!JSON.parse(String(target.profile || '{}')).installed?.includes('documents'))
          throw new PublicError(409, '这项任务没有启用附件解析，可在新消息中添加附件。');
        db.checkUploadSpace(project, encoded.length);
        for (const file of files) if (file.text) db.workspace.write(project, file.name, file.text);
      }
      const result = this.sql
        .prepare(
          'INSERT INTO run_guidance(run_id,request_id,prompt,uploads_json,received_at) VALUES(?,?,?,?,?)',
        )
        .run(run, key, prompt, encoded, Date.now());
      this.sql.prepare('DELETE FROM run_candidates WHERE run_id=?').run(run);
      this.sql.prepare('DELETE FROM run_source_drafts WHERE run_id=?').run(run);
      if (!db.revisions.ticket(run))
        this.sql
          .prepare(
            "UPDATE runs SET delivery_json=json_set(delivery_json,'$.kind','pending','$.questions',json('[]')) WHERE id=? AND delivery_json IS NOT NULL",
          )
          .run(run);
      else
        this.sql
          .prepare('UPDATE revision_tasks SET replay_json=NULL WHERE verify_id=? AND result IS NULL')
          .run(run);
      db.trace(run, 'guidance-' + result.lastInsertRowid, '已收到补充，将在下一次模型调用中处理');
      return { runId: run, fresh: true };
    });
  }
  requests(r: Pick<Work, 'id' | 'prompt'>) {
    const rows = this.sql.prepare('SELECT prompt FROM run_guidance WHERE run_id=? ORDER BY id').all(r.id);
    return [r.prompt, ...rows.map((x) => String(x.prompt))];
  }
  text(r: Pick<Work, 'id' | 'prompt'>) {
    return this.requests(r).join('\n');
  }
  search(r: Pick<Work, 'id' | 'prompt'>, installed: boolean) {
    if (!installed) return 'disabled';
    const rows = this.sql
      .prepare('SELECT prompt FROM run_guidance WHERE run_id=? ORDER BY id DESC')
      .all(r.id);
    for (const row of rows) {
      const mode = searchMode(String(row.prompt), true);
      if (mode !== 'auto') return mode;
    }
    return searchMode(r.prompt, true);
  }
  apply(run: string, body: Record<string, unknown>) {
    const rows = this.sql
      .prepare('SELECT prompt,uploads_json FROM run_guidance WHERE run_id=? ORDER BY id')
      .all(run);
    if (!rows.length) return;
    const messages = rows.map((r) => {
      const files: Upload[] = JSON.parse(String(r.uploads_json));
      const content = [
        {
          type: 'input_text',
          text:
            'User amendment to the current task:\n' +
            JSON.stringify({
              request: r.prompt,
              attachments: files.map((f) => ({ name: f.name, text: f.text })),
            }),
        },
        ...files.flatMap((f) =>
          f.image
            ? [
                {
                  type: 'input_image',
                  image_url: 'data:' + f.image.mime + ';base64,' + f.image.data,
                  detail: 'auto',
                },
              ]
            : [],
        ),
      ];
      return { role: 'user', content };
    });
    body.input = [...(Array.isArray(body.input) ? body.input : []), ...messages];
  }
  markSent(run: string, attempt: number) {
    this.sql
      .prepare('UPDATE run_guidance SET first_attempt=? WHERE run_id=? AND first_attempt IS NULL')
      .run(attempt, run);
  }
}
