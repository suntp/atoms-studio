import type { DatabaseSync } from 'node:sqlite';
import type { Run, Trace } from '../shared/types.ts';

type Outcome = {
  id: string;
  user: string;
  status: Run['status'] | 'interrupted';
  answer: string | null;
  error: string | null;
  trace: string;
  version: number | null;
};
const columns = `r.id,r.user_prompt AS user,r.status,r.error_message AS error,r.trace_json AS trace,v.version_no AS version,
  COALESCE(r.report_body,r.assistant_summary,'') || CASE WHEN r.question_json IS NOT NULL THEN ' ' || json_extract(r.question_json,'$.options') ELSE '' END AS answer`;
const from = ' FROM runs r LEFT JOIN versions v ON v.run_id=r.id ';
const states: Record<Outcome['status'], string> = {
  queued: '正在排队',
  generating: '正在生成',
  validating: '正在校验',
  repairing: '正在修订',
  interrupted: '执行中断',
  failed: '生成失败',
  succeeded: '已完成',
};

export class TaskHistory {
  constructor(private db: DatabaseSync) {}
  private summary(row: Outcome) {
    const trace = JSON.parse(row.trace) as Trace[];
    const steps = trace.filter((t) => /^(invalid-|cutoff-|files-|tool-|valid$|model-)/.test(t.key));
    const diagnostic = steps.findLast((t) => /^(invalid-|cutoff-)/.test(t.key))?.label;
    const detail = [...new Set([row.error, diagnostic, steps.at(-1)?.label].filter(Boolean))];
    if (row.status === 'failed' || row.status === 'interrupted') {
      // Older runs stored truncated provider responses as successful calls. Use only the observed token count.
      const hit = this.db
        .prepare(
          `SELECT COUNT(*) n FROM run_attempts WHERE run_id=? AND purpose='build' AND
        (json_extract(diagnostics_json,'$[0]')='output_limit' OR json_extract(usage_json,'$.output')=8000)`,
        )
        .get(row.id);
      if (Number(hit?.n)) detail.push('有 ' + hit!.n + ' 次构建输出达到单次长度上限。');
    }
    return [states[row.status], row.version ? '已保存 v' + row.version : undefined, ...detail]
      .filter(Boolean)
      .join(' · ');
  }
  *recent(project: string, exclude: string) {
    const rows = this.db
      .prepare(
        `SELECT ${columns},COALESCE((SELECT char(10)||group_concat(g.prompt,char(10) ORDER BY g.id) FROM run_guidance g WHERE g.run_id=r.id),'') AS notes
      ${from} WHERE r.project_id=? AND r.id<>? AND r.manual=0 AND r.status IN ('succeeded','failed','interrupted') ORDER BY r.created_at DESC,r.rowid DESC LIMIT 80`,
      )
      .iterate(project, exclude) as Iterable<Outcome & { notes: string }>;
    for (const row of rows)
      yield {
        user: row.user + row.notes,
        assistant: row.status === 'succeeded' ? (row.answer ?? '') : this.summary(row),
      };
  }
  lookup(project: string, prompt: string, target?: string) {
    const query = prompt
      .trim()
      .toLowerCase()
      .replace(/[？?！!。\s]+$/g, '');
    const failed =
      /^(?:(?:刚才|上次|刚刚|之前|上一项)(?:的)?(?:任务)?)?(?:怎么(?:生成)?失败了|为什么(?:生成|任务|会)?失败(?:了)?|失败原因(?:是什么)?)$/.test(
        query,
      );
    if (
      !failed &&
      !/^(?:什么进度了|(?:现在|目前|当前|任务|生成|构建|上个任务|上一个任务)?(?:的)?进度(?:怎么样|如何|到哪了|到哪一步了|是什么|呢|了)?|做到哪(?:儿|一步)?了|进展如何|任务状态|what.s the status|task status)$/.test(
        query,
      )
    )
      return null;
    const eligible =
      "r.project_id=? AND r.manual=0 AND COALESCE(json_extract(r.trace_json,'$[0].key'),'')<>'status-snapshot'";
    const row = this.db
      .prepare(
        `SELECT ${columns} ${from} WHERE ${eligible}
      ${target ? 'AND r.id=?' : ''} ORDER BY
      ${failed ? "CASE WHEN r.status IN ('failed','interrupted') THEN 0 ELSE 1 END," : ''}
      CASE WHEN r.drained=0 AND r.waiting=0 THEN 0 WHEN json_extract(r.delivery_json,'$.kind') IN ('page','report','report_page') OR r.status IN ('failed','interrupted') THEN 1 ELSE 2 END,
      r.created_at DESC,r.rowid DESC LIMIT 1`,
      )
      .get(project, ...(target ? [target] : [])) as Outcome | undefined;
    if (!row) return null;
    return (
      '「' +
      row.user.slice(0, 170) +
      '」' +
      this.summary(row) +
      (row.status === 'succeeded' && row.answer ? '\n\n' + row.answer.slice(0, 450) : '')
    );
  }
}
