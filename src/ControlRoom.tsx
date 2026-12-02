import { Marketplace } from './Marketplace.tsx';
import { Schedules } from './Schedules.tsx';
import { useEffect, useState } from 'react';
import { Activity, CalendarClock, Puzzle, Settings2 } from 'lucide-react';
import { MODEL_NAMES, type Catalog, type Project } from '../shared/types.ts';
import { efforts, maxWindow, modelIds, type Preferences, type UsageReport } from '../shared/workbench.ts';
import { api, errorText } from './api.ts';

export type ControlPage = 'settings' | 'usage' | 'plugins' | 'schedules';
export const pageNames: Record<ControlPage, string> = {
  settings: '模型设置',
  usage: '额度与用量',
  plugins: '插件市场',
  schedules: '定时任务',
};
const usd = (v: number | null) =>
  v === null
    ? '待结算'
    : '$' + (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
const hit = (n: number, total: number) => (total ? ((100 * n) / total).toFixed(1) + '%' : '—');
type Props = {
  page: ControlPage;
  prefs: Preferences;
  catalog: Catalog;
  projects: Project[];
  save: (p: Preferences) => Promise<void>;
  go: (r: string) => void;
  refresh: () => void;
};
export function ControlRoom({ page, prefs, catalog, projects, save, go, refresh }: Props) {
  const [draft, setDraft] = useState<Preferences>(prefs),
    [message, setMessage] = useState(''),
    [pending, setPending] = useState(false);
  const [usage, setUsage] = useState<UsageReport>();
  const [day, setDay] = useState('');
  useEffect(() => {
    setDraft(prefs);
  }, [prefs]);
  useEffect(() => {
    let live = true;
    setMessage('');
    if (page === 'usage')
      api<UsageReport>('/usage')
        .then((v) => {
          if (live) setUsage(v);
        })
        .catch((e) => {
          if (live) setMessage(errorText(e));
        });
    return () => {
      live = false;
    };
  }, [page]);
  async function act(fn: () => Promise<void>, ok = '') {
    if (pending) return;
    setPending(true);
    setMessage('');
    try {
      await fn();
      setMessage(ok);
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setPending(false);
    }
  }
  const policy = (id: (typeof modelIds)[number], patch: Partial<Preferences['models'][typeof id]>) =>
    setDraft((d) => ({ ...d, models: { ...d.models, [id]: { ...d.models[id], ...patch } } }));
  return (
    <section className="control-page">
      <header>
        <div className="control-icon">
          {page === 'plugins' ? (
            <Puzzle />
          ) : page === 'schedules' ? (
            <CalendarClock />
          ) : page === 'usage' ? (
            <Activity />
          ) : (
            <Settings2 />
          )}
        </div>
        <h1>{pageNames[page]}</h1>
      </header>
      {message && (
        <p className="inline-feedback" role="status">
          {message}
        </p>
      )}
      {page === 'settings' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => save(draft), '设置已保存，下次请求生效。');
          }}
        >
          <label className="form-row">
            <span>
              <b>默认模型</b>
              <small>新会话和选择「默认」的请求使用此模型。</small>
            </span>
            <select
              value={draft.defaultModel}
              onChange={(e) =>
                setDraft({ ...draft, defaultModel: e.target.value as Preferences['defaultModel'] })
              }
            >
              {modelIds.map((m) => (
                <option value={m} key={m}>
                  {MODEL_NAMES[m]}
                </option>
              ))}
            </select>
          </label>
          {modelIds.map((m) => (
            <fieldset key={m}>
              <legend>{MODEL_NAMES[m]}</legend>
              <label>
                最大上下文（tokens）
                <input
                  type="number"
                  min={8192}
                  max={maxWindow}
                  required
                  value={draft.models[m].context || ''}
                  onChange={(e) => policy(m, { context: Number(e.target.value) })}
                />
              </label>
              <label>
                思考强度
                <select
                  value={draft.models[m].effort}
                  onChange={(e) => policy(m, { effort: e.target.value as (typeof efforts)[number] })}
                >
                  {efforts.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            </fieldset>
          ))}
          <button className="primary-action" disabled={pending}>
            保存模型设置
          </button>
          <a className="context-payload-link" href="/api/context/initial" target="_blank" rel="noreferrer">
            查看初始化提示词、工具、技能及完整输入示例 ↗
          </a>
        </form>
      )}
      {page === 'plugins' && <Marketplace prefs={prefs} save={save} changed={refresh} />}
      {page === 'usage' && (
        <>
          <p>时间按 UTC 统计。金额为本次模型和搜索用量的美元估算，未结算请求保留预算。</p>
          {usage ? (
            <>
              <div className="metric-row">
                <article>
                  <small>今日可用演示额度</small>
                  <b>{usd(usage.remaining)}</b>
                </article>
                <article>
                  <small>访客每日预算</small>
                  <b>{usd(usage.limit)}</b>
                  <small>剩余 {usd(usage.visitorRemaining)}</small>
                </article>
                <article>
                  <small>全站每日预算</small>
                  <b>{usd(usage.siteLimit)}</b>
                  <small>剩余 {usd(usage.siteRemaining)}</small>
                </article>
                <article>
                  <small>今日模型请求</small>
                  <b>{usage.days.find((x) => x.day === usage.today)?.requests ?? 0}</b>
                </article>
              </div>
              <h2>模型额度</h2>
              <p>
                两款模型共用演示预算。供应商账户现金余额仅在计费后台可见。速率配额来自最近一次响应，按供应商周期重置。
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>模型</th>
                      <th>今日费用</th>
                      <th>缓存命中</th>
                      <th>上报剩余 tokens / 请求</th>
                      <th>上报时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.models.map((m) => (
                      <tr key={m.model}>
                        <td>{MODEL_NAMES[m.model]}</td>
                        <td>{usd(m.cost)}</td>
                        <td>{hit(m.cached, m.input)}</td>
                        <td>
                          {m.providerTokens?.toLocaleString() ?? '未提供'} /{' '}
                          {m.providerRequests?.toLocaleString() ?? '未提供'}
                        </td>
                        <td>{m.observedAt ? new Date(m.observedAt).toLocaleString() : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h2>每日用量</h2>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>输入 / 输出 tokens</th>
                      <th>命中率</th>
                      <th>联网次数</th>
                      <th>费用 / 预留</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.days.map((d) => (
                      <tr key={d.day}>
                        <td>{d.day}</td>
                        <td>
                          {d.input.toLocaleString()} / {d.output.toLocaleString()}
                        </td>
                        <td>{hit(d.cached, d.input)}</td>
                        <td>{d.searches}</td>
                        <td>
                          {usd(d.cost)} / {usd(d.reserved)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="section-head">
                <h2>每次模型请求</h2>
                <select aria-label="筛选请求日期" value={day} onChange={(e) => setDay(e.target.value)}>
                  <option value="">最近 30 天</option>
                  {usage.days.map((d) => (
                    <option key={d.day}>{d.day}</option>
                  ))}
                </select>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>项目 / 请求</th>
                      <th>模型</th>
                      <th>输入 / 输出 tokens</th>
                      <th>窗口合计 / 设置上限</th>
                      <th>缓存读取 / 命中率</th>
                      <th>估算费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.requests
                      .filter((r) => !day || new Date(r.startedAt).toISOString().startsWith(day))
                      .map((r) => (
                        <tr key={r.runId + ':' + r.number}>
                          <td>
                            {r.projectTitle} · #{r.number}
                            <small>{new Date(r.startedAt).toLocaleString()}</small>
                          </td>
                          <td>{MODEL_NAMES[r.model]}</td>
                          <td>
                            {(r.input + r.cached + r.cacheWrites).toLocaleString()} /{' '}
                            {r.output.toLocaleString()}
                          </td>
                          <td>
                            {(r.input + r.cached + r.cacheWrites + r.output).toLocaleString()} /{' '}
                            {r.contextLimit?.toLocaleString() ?? '—'}
                          </td>
                          <td>
                            {r.cached.toLocaleString()} / {hit(r.cached, r.input + r.cached + r.cacheWrites)}
                          </td>
                          <td>
                            {usd(r.cost)}
                            {r.cost === null ? ' · ' + usd(r.reserved) : ''}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!usage.requests.length && <p>第一次模型调用完成后会显示用量。</p>}
            </>
          ) : (
            <p>正在读取用量…</p>
          )}
        </>
      )}
      {page === 'schedules' && <Schedules projects={projects} catalog={catalog} go={go} />}
    </section>
  );
}
