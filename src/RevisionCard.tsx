import { Hammer, ScanLine } from 'lucide-react';
import type { AgentReceipt } from '../shared/revision.ts';
import type { RunStatus, Trace } from '../shared/types.ts';
const states: Record<RunStatus, string> = {
  queued: '已排队',
  generating: '执行中',
  validating: '检查中',
  repairing: '修订中',
  succeeded: '已完成',
  failed: '执行失败',
};
const outcomes = { pass: '复测通过', fail: '复测未通过', inconclusive: '待人工复核' };
const money = (micros: number) => '$' + (micros / 1e6).toFixed(6);
export function AgentCard({
  agent: a,
  status,
  trace,
  error,
}: {
  agent: AgentReceipt;
  status: RunStatus;
  trace?: Trace[];
  error?: string | null;
}) {
  const verify = a.role === 'verifier',
    outcome = verify && a.result ? outcomes[a.result] : states[status];
  return (
    <section className="agent-card" aria-label={verify ? '验收 Agent 任务' : '构建 Agent 任务'}>
      <header>
        {verify ? <ScanLine size={16} /> : <Hammer size={16} />}
        <strong>{verify ? '验收 Agent' : '构建 Agent'}</strong>
        <b className={'agent-outcome ' + (verify ? a.result || '' : status)}>{outcome}</b>
      </header>
      <p>
        v{a.base}
        {a.candidate ? ' → v' + a.candidate : ''} · {a.width} × {a.height} · <code>{a.target.tag}</code>{' '}
        {a.target.text}
      </p>
      <div className="agent-account">
        {a.calls} 次模型请求 · 费用估算 {money(a.billed)}
        {a.pendingCost > 0 && <> · 待结算预留 {money(a.pendingCost)}</>}
        {a.calls > 0 && (
          <small>
            输入 {a.input.toLocaleString()} / 输出 {a.output.toLocaleString()} tokens
          </small>
        )}
      </div>
      {!!trace?.length && <p>{trace.at(-1)?.label}</p>}
      {!!a.tools.length && (
        <details>
          <summary>工具调用（{a.tools.length}）</summary>
          <ol>
            {a.tools.map((tool, i) => (
              <li key={i}>
                <time>{new Date(tool.at).toLocaleTimeString()}</time> <code>{tool.name}</code>
              </li>
            ))}
          </ol>
        </details>
      )}
      {verify && a.evidence && (
        <details>
          <summary>两版浏览器实测</summary>
          <p>原版　{a.evidence.original}</p>
          <p>新版　{a.evidence.candidate}</p>
          {a.evidence.clicked && <p>已执行点按</p>}
        </details>
      )}
      {((verify && a.reason) || error) && <p className="agent-reason">{(verify && a.reason) || error}</p>}
    </section>
  );
}
