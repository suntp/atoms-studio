import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CalendarClock,
  Check,
  Folder,
  Globe,
  BookOpenText,
  Image,
  MessageCircle,
  Puzzle,
  Settings2,
  Terminal,
  Workflow,
} from 'lucide-react';
import { MODEL_NAMES, type Catalog, type Project } from '../shared/types.ts';
import {
  efforts,
  maxWindow,
  modelIds,
  plugins,
  type Preferences,
  type Schedule,
  type ScheduleSpec,
  type UsageReport,
} from '../shared/workbench.ts';
import { api, errorText } from './api.ts';

export type ControlPage = 'settings' | 'usage' | 'plugins' | 'schedules';
export const pageNames: Record<ControlPage, string> = {
  settings: '模型设置',
  usage: '额度与用量',
  plugins: '插件市场',
  schedules: '定时任务',
};
const icons = {
  deepReports: BookOpenText,
  statistics: Activity,
  files: Folder,
  terminal: Terminal,
  inspection: Activity,
  clarify: MessageCircle,
  search: Globe,
  documents: Image,
  diagrams: Workflow,
};
const usd = (v: number | null) =>
  v === null
    ? '待结算'
    : '$' + (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
const hit = (n: number, total: number) => (total ? ((100 * n) / total).toFixed(1) + '%' : '—');
const dateInput = (time: number) => {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
type Props = {
  page: ControlPage;
  prefs: Preferences;
  catalog: Catalog;
  projects: Project[];
  save: (p: Preferences) => Promise<void>;
  go: (r: string) => void;
};
export function ControlRoom({ page, prefs, catalog, projects, save, go }: Props) {
  const [draft, setDraft] = useState<Preferences>(prefs),
    [message, setMessage] = useState(''),
    [pending, setPending] = useState(false);
  const [usage, setUsage] = useState<UsageReport>(),
    [schedules, setSchedules] = useState<Schedule[]>([]),
    [query, setQuery] = useState('');
  const [target, setTarget] = useState(projects[0]?.id ?? ''),
    [prompt, setPrompt] = useState(''),
    [frequency, setFrequency] = useState<ScheduleSpec['frequency']>('once'),
    [model, setModel] = useState<ScheduleSpec['model']>('default'),
    [start, setStart] = useState(() => dateInput(Date.now() + 3600000));
  const scheduleKey = useRef<{ signature: string; id: string } | null>(null);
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
    if (page === 'schedules')
      api<Schedule[]>('/schedules')
        .then((v) => {
          if (live) setSchedules(v);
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
  useEffect(() => {
    if (page !== 'schedules') return;
    let keep = true;
    const refresh = () => {
      if (document.visibilityState === 'visible')
        void api<Schedule[]>('/schedules')
          .then((rows) => {
            if (keep) setSchedules(rows);
          })
          .catch((e) => {
            if (keep) setMessage(errorText(e));
          });
    };
    const next = Math.min(...schedules.filter((s) => s.enabled && s.nextAt).map((s) => s.nextAt!)),
      timer = Number.isFinite(next)
        ? setTimeout(refresh, Math.min(2147483647, Math.max(10000, next - Date.now() + 10500)))
        : undefined;
    document.addEventListener('visibilitychange', refresh);
    return () => {
      keep = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [page, schedules]);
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
        </form>
      )}
      {page === 'plugins' && (
        <>
          <p>
            已安装 {prefs.installed.length} / {plugins.length} 个插件。安装或移除后，从下一轮对话生效。
          </p>
          <input
            className="filter-input"
            aria-label="搜索插件"
            placeholder="搜索插件"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="plugin-grid">
            {plugins
              .filter((p) => (p.name + p.description + p.group).includes(query))
              .map((p) => {
                const installed = prefs.installed.includes(p.id),
                  Icon = icons[p.id];
                return (
                  <article className="plugin-card" key={p.id}>
                    <Icon size={21} />
                    <small>{p.group}</small>
                    <h3>{p.name}</h3>
                    <p>{p.description}</p>
                    <button
                      type="button"
                      aria-label={(installed ? '移除' : '安装') + p.name}
                      disabled={pending}
                      onClick={() =>
                        void act(() =>
                          save({
                            ...prefs,
                            installed: installed
                              ? prefs.installed.filter((k) => k !== p.id)
                              : [...prefs.installed, p.id],
                          }),
                        )
                      }
                    >
                      {installed && <Check size={13} />} {installed ? '已安装 · 移除' : '安装插件'}
                    </button>
                  </article>
                );
              })}
          </div>
        </>
      )}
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
                            {r.cached.toLocaleString()} /{' '}
                            {hit(r.cached, r.input + r.cached + r.cacheWrites)}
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
      {page === 'schedules' && (
        <>
          <p>
            到期任务写入指定会话，使用同一套模型预算。在线时每 10 秒检查一次。云端休眠时按约 15
            分钟的外部时钟唤醒，排队可能延迟。错过的周期合并执行一次。
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                const signature = JSON.stringify([target, prompt, frequency, model, start]);
                if (scheduleKey.current?.signature !== signature)
                  scheduleKey.current = { signature, id: crypto.randomUUID() };
                setSchedules(
                  await api<Schedule[]>('/schedules', 'POST', {
                    requestId: scheduleKey.current.id,
                    projectId: target,
                    prompt,
                    frequency,
                    model,
                    start: new Date(start).getTime(),
                    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  }),
                );
                scheduleKey.current = null;
                setPrompt('');
              }, '定时任务已创建。');
            }}
          >
            <label>
              所属会话
              <select required value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="" disabled>
                  选择已有会话
                </option>
                {projects.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              任务内容
              <textarea
                required
                maxLength={3000}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="例如：联网查询本周的前端工具更新，给出来源"
              />
            </label>
            <div className="control-fields">
              <label>
                重复
                <select
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as typeof frequency)}
                >
                  {Object.entries({
                    once: '仅一次',
                    hourly: '每小时',
                    daily: '每天',
                    weekly: '每周',
                  }).map(([k, l]) => (
                    <option value={k} key={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                开始时间 · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <input
                  required
                  type="datetime-local"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                模型
                <select value={model} onChange={(e) => setModel(e.target.value as typeof model)}>
                  <option value="default">访客默认模型</option>
                  {catalog.available.map((m) => (
                    <option value={m} key={m}>
                      {MODEL_NAMES[m]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button className="primary-action" disabled={pending || !projects.length}>
              创建定时任务
            </button>
            {!projects.length && (
              <button type="button" onClick={() => go('home')}>
                先创建一个会话
              </button>
            )}
          </form>
          <h2>已保存的任务</h2>
          {schedules.map((s) => (
            <article className="schedule-row" key={s.id}>
              <div>
                <b>{s.prompt}</b>
                <small>
                  {s.projectTitle} ·{' '}
                  {s.enabled
                    ? '下次 ' + new Date(s.nextAt!).toLocaleString()
                    : s.frequency === 'once' && s.lastAt
                      ? '已执行'
                      : '已暂停'}
                  {s.lastAt ? ' · 上次 ' + new Date(s.lastAt).toLocaleString() : ''}
                </small>
                {s.error && <small>{s.error}</small>}
              </div>
              <button onClick={() => go(s.projectId)}>查看会话</button>
              {(s.enabled || s.frequency !== 'once' || !s.lastAt) && (
                <button
                  disabled={pending}
                  onClick={() =>
                    void act(async () =>
                      setSchedules(
                        await api('/schedules/' + s.id, 'PUT', {
                          action: s.enabled ? 'pause' : 'resume',
                        }),
                      ),
                    )
                  }
                >
                  {s.enabled ? '暂停' : '恢复'}
                </button>
              )}
              <button
                disabled={pending}
                onClick={() =>
                  void act(async () =>
                    setSchedules(await api('/schedules/' + s.id, 'PUT', { action: 'delete' })),
                  )
                }
              >
                移除
              </button>
            </article>
          ))}
          {!schedules.length && <p>还没有定时任务。</p>}
        </>
      )}
    </section>
  );
}
