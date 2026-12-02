import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentReceipt,
  ReplayPair,
  ReviewResult,
  RevisionInput,
  RevisionProgress,
} from '../shared/revision.ts';
import type { Run } from '../shared/types.ts';
import { validSelector } from '../shared/visual.ts';
import { PublicError } from './config.ts';
import { isUuid } from './mobile.ts';
import type { Store } from './store.ts';
import { stateJson } from './validation.ts';

type Ticket = {
  build: string;
  verify: string;
  source: string;
  project: string;
  owner: string;
  candidate: string | null;
  base: number;
  number: number | null;
  input: string;
  note: string;
  width: number;
  height: number;
  conversation: number | null;
  submission: number | null;
  replay: string | null;
  result: ReviewResult | null;
  reason: string | null;
};
const ticketQuery = `SELECT t.build_id AS build,t.verify_id AS verify,t.source_id AS source,t.project_id AS project,
 p.visitor_id AS owner,v.id AS candidate,b.version_no AS base,v.version_no AS number,
 t.input_json AS input,t.note,t.width,t.height,t.conversation_id AS conversation,t.submission_id AS submission,t.replay_json AS replay,t.result,t.reason
 FROM revision_tasks t JOIN projects p ON p.id=t.project_id JOIN versions b ON b.id=t.source_id LEFT JOIN versions v ON v.run_id=t.build_id`;
type PhoneFeedback = Partial<
  Record<
    | 'requestId'
    | 'element'
    | 'action'
    | 'expectedText'
    | 'state'
    | 'verdict'
    | 'width'
    | 'height'
    | 'zone'
    | 'versionId'
    | 'note'
    | 'expectedRevision',
    unknown
  >
>;
function validated(body: PhoneFeedback): RevisionInput {
  const p = body.element as Partial<RevisionInput['element']> | null;
  if (
    !p ||
    !validSelector(p.selector) ||
    typeof p.tag !== 'string' ||
    !/^[a-z][a-z0-9-]{0,29}$/.test(p.tag) ||
    typeof p.text !== 'string' ||
    p.text.length > 160 ||
    (body.action !== 'auto' && body.action !== 'inspect' && body.action !== 'click') ||
    typeof body.expectedText !== 'string' ||
    body.expectedText.length > 160 ||
    body.state === undefined ||
    typeof body.width !== 'number' ||
    typeof body.height !== 'number' ||
    !Number.isInteger(body.width) ||
    !Number.isInteger(body.height) ||
    body.width < 1 ||
    body.height < 1 ||
    body.width > 4096 ||
    body.height > 4096
  )
    throw new PublicError(400, '请在预览中重新点选目标，并填写有效的复测条件。');
  const state = body.state as RevisionInput['state'];
  stateJson(state);
  return {
    element: { selector: p.selector, tag: p.tag, text: p.text },
    action: body.action,
    expectedText: body.expectedText.trim(),
    state,
  };
}
export class Revisions {
  constructor(private sql: DatabaseSync) {}
  ticket(run: string) {
    return this.sql.prepare(ticketQuery + ' WHERE t.build_id=? OR t.verify_id=?').get(run, run) as
      Ticket | undefined;
  }
  submit(db: Store, phone: string, pair: string, body: PhoneFeedback) {
    return db.transaction(() => {
      const grant = db.mobile.granted(phone, pair, true);
      if (body.verdict !== 'changes') return db.mobile.record(phone, pair, body);
      if (!isUuid(body.requestId)) throw new PublicError(400, '请重新提交验收。');
      const input = validated(body);
      const signature = createHash('sha256')
        .update(JSON.stringify([body.versionId, body.note, body.width, body.height, input]))
        .digest('hex');
      const prior = this.sql
        .prepare('SELECT build_id AS build,signature FROM revision_tasks WHERE project_id=? AND request_id=?')
        .get(grant.project, body.requestId);
      if (prior) {
        if (prior.signature !== signature) throw new PublicError(409, '这次验收的内容已改变，请重新提交。');
        return { buildId: prior.build };
      }
      const receipt = db.mobile.record(phone, pair, body, true);
      const details = JSON.stringify({
        ...input.element,
        action: input.action,
        expectedText: input.expectedText,
        viewport: [receipt.width, receipt.height],
      });
      const prompt =
        '手机验收 v' +
        receipt.number +
        ' 需调整：' +
        receipt.note +
        '\n目标与复测条件：' +
        details +
        '\n修改上述元素，保留其可定位的选择器、其他交互及已有数据。';
      const args = { baseId: receipt.versionId, timeZone: body.zone ?? 'UTC' };
      const build = db.admitProjectMessage(grant.owner, grant.project, {
        ...args,
        requestId: 'fix:' + randomUUID(),
        prompt,
      }).runId;
      const verify = db.admitProjectMessage(grant.owner, grant.project, {
        ...args,
        requestId: 'verify:' + randomUUID(),
        prompt: '独立复测 v' + receipt.number + ' 的手机验收意见：' + receipt.note,
      }).runId;
      this.sql
        .prepare(
          `INSERT INTO revision_tasks(build_id,verify_id,project_id,source_id,review_revision,request_id,signature,note,input_json,width,height)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          build,
          verify,
          grant.project,
          receipt.versionId,
          receipt.revision,
          body.requestId,
          signature,
          receipt.note,
          JSON.stringify(input),
          receipt.width,
          receipt.height,
        );
      this.sql
        .prepare("UPDATE runs SET delivery_json=json_set(delivery_json,'$.kind','page') WHERE id=?")
        .run(build);
      return { buildId: build, verifyId: verify };
    });
  }
  tool(run: string, call: string, name: string) {
    this.sql
      .prepare(
        `INSERT OR IGNORE INTO revision_tool_calls(run_id,call_id,name,at)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM revision_tasks WHERE build_id=? OR verify_id=?)`,
      )
      .run(run, call, name, Date.now(), run, run);
  }
  agent(id: string, t = this.ticket(id)): AgentReceipt | undefined {
    if (!t) return;
    const usage = this.sql
      .prepare(
        `SELECT COUNT(*) AS calls,COALESCE(SUM(estimated_usd_micros),0) AS billed,
      COALESCE(SUM(CASE WHEN estimated_usd_micros IS NULL THEN reserved_usd_micros END),0) AS pendingCost,
      COALESCE(SUM(json_extract(usage_json,'$.input')+json_extract(usage_json,'$.cacheRead')+json_extract(usage_json,'$.cacheWrite')),0) AS input,
      COALESCE(SUM(json_extract(usage_json,'$.output')),0) AS output FROM run_attempts WHERE run_id=?`,
      )
      .get(id) as Pick<AgentReceipt, 'calls' | 'billed' | 'pendingCost' | 'input' | 'output'>;
    const tools = this.sql
      .prepare('SELECT name,at FROM revision_tool_calls WHERE run_id=? ORDER BY rowid')
      .all(id) as AgentReceipt['tools'];
    let evidence: AgentReceipt['evidence'] = null;
    if (t.verify === id && t.replay) {
      const p: ReplayPair = JSON.parse(t.replay);
      const show = (s: typeof p.candidate) =>
        s.before.found
          ? s.before.tag +
            ' · ' +
            s.before.width +
            ' × ' +
            s.before.height +
            ' px · ' +
            s.before.styles.backgroundColor +
            ' · ' +
            s.after.text.slice(0, 120)
          : '未找到目标';
      evidence = { original: show(p.original), candidate: show(p.candidate), clicked: p.candidate.clicked };
    }
    return {
      tools,
      evidence,
      role: t.build === id ? 'builder' : 'verifier',
      base: t.base,
      candidate: t.number,
      target: JSON.parse(t.input).element,
      note: t.note,
      width: t.width,
      height: t.height,
      result: t.result,
      reason: t.reason,
      ...usage,
    };
  }
  latest(project: string): RevisionProgress[] {
    const t = this.sql
      .prepare(ticketQuery + ' WHERE t.project_id=? ORDER BY t.rowid DESC LIMIT 1')
      .get(project) as Ticket | undefined;
    return t
      ? [t.build, t.verify].map((id) => {
          const row = this.sql
            .prepare('SELECT status,trace_json AS trace,error_message AS error FROM runs WHERE id=?')
            .get(id)!;
          return {
            id,
            agent: this.agent(id, t)!,
            status: row.status as Run['status'],
            trace: JSON.parse(String(row.trace)),
            error: row.error as string | null,
          };
        })
      : [];
  }
  conversation(id: string, conversation: number) {
    this.sql
      .prepare('UPDATE revision_tasks SET conversation_id=? WHERE verify_id=? AND conversation_id IS NULL')
      .run(conversation, id);
  }
  witnessed(id: string, replay: ReplayPair) {
    this.sql
      .prepare('UPDATE revision_tasks SET replay_json=? WHERE verify_id=? AND replay_json IS NULL')
      .run(JSON.stringify(replay), id);
  }
  conclude(id: string, result: ReviewResult, reason: string) {
    this.sql
      .prepare('UPDATE revision_tasks SET result=?,reason=? WHERE verify_id=? AND result IS NULL')
      .run(result, reason, id);
  }
}
