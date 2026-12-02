import { useCallback, useEffect, useRef, useState } from 'react';
import { DateTime, IANAZone } from 'luxon';
import { CalendarClock, MessagesSquare, Plus, Repeat2 } from 'lucide-react';
import type { Catalog, Project } from '../shared/types.ts';
import { MODEL_NAMES } from '../shared/types.ts';
import type { Schedule, ScheduleSpec, ScheduleNotice } from '../shared/workbench.ts';
import { api, errorText } from './api.ts';

const units = { minutely: '分钟', hourly: '小时', daily: '天', weekly: '周', monthly: '个月' };
const frequencies = {
  once: '仅一次',
  hourly: '每小时',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  custom: '自定义',
};
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export function Schedules({
  projects,
  catalog,
  go,
}: {
  projects: Project[];
  catalog: Catalog;
  go: (s: string) => void;
}) {
  const [rows, setRows] = useState<Schedule[]>([]),
    [notices, setNotices] = useState<ScheduleNotice[]>([]),
    [notification, setNotification] = useState<NonNullable<ScheduleSpec['notification']>>('important'),
    [target, setTarget] = useState<'new' | 'existing'>('new'),
    [project, setProject] = useState(projects[0]?.id ?? ''),
    [prompt, setPrompt] = useState(''),
    [freq, setFreq] = useState<keyof typeof frequencies>('once'),
    [unit, setUnit] = useState<keyof typeof units>('daily'),
    [every, setEvery] = useState(1),
    [zone, setZone] = useState(localZone),
    [start, setStart] = useState(DateTime.local().plus({ hours: 1 }).toFormat("yyyy-MM-dd'T'HH:mm")),
    [model, setModel] = useState<ScheduleSpec['model']>('default'),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const retry = useRef({ signature: '', id: '' });
  const refresh = useCallback(
    () =>
      Promise.all([api<Schedule[]>('/schedules'), api<ScheduleNotice[]>('/schedule-notices')])
        .then(([s, n]) => {
          setRows(s);
          setNotices(n);
        })
        .catch((e) => setMessage(errorText(e))),
    [],
  );
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15000);
    return () => clearInterval(timer);
  }, [refresh]);
  async function action(fn: () => Promise<Schedule[]>, success = '') {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      setRows(await fn());
      setMessage(success);
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="schedule-designer"
        onSubmit={(e) => {
          e.preventDefault();
          void action(async () => {
            if (!IANAZone.isValidZone(zone) && zone !== 'UTC') throw Error('请选择有效的 IANA 时区。');
            const date = DateTime.fromISO(start, { zone });
            if (!date.isValid || date.toFormat("yyyy-MM-dd'T'HH:mm") !== start)
              throw Error('所选时区没有这个本地时间。');
            const spec = {
              target,
              notification,
              projectId: target === 'new' ? '' : project,
              model,
              prompt,
              frequency: freq === 'custom' ? unit : freq,
              every: freq === 'custom' ? every : 1,
              zone,
              start: date.toMillis(),
            };
            const signature = JSON.stringify(spec);
            if (retry.current.signature !== signature)
              retry.current = { signature, id: crypto.randomUUID() };
            const result = await api<Schedule[]>('/schedules', 'POST', {
              ...spec,
              requestId: retry.current.id,
            });
            retry.current.signature = '';
            setPrompt('');
            return result;
          }, '定时任务已创建。');
        }}
      >
        <div>
          <h2>任务</h2>
          <label>
            任务内容
            <textarea
              required
              maxLength={3000}
              placeholder="描述要运行的任务"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <fieldset>
            <legend>运行于</legend>
            {(['new', 'existing'] as const).map((k) => (
              <label className="schedule-destination" key={k}>
                <input
                  type="radio"
                  name="schedule-target"
                  checked={target === k}
                  onChange={() => setTarget(k)}
                />
                <span>
                  <b>{k === 'new' ? '创建新聊天' : '使用现有聊天'}</b>
                  <small>
                    {k === 'new' ? '每次在独立会话中开始。' : '沿用所选会话的上下文和当前版本。'}
                  </small>
                </span>
              </label>
            ))}
            {target === 'existing' && (
              <select
                required
                aria-label="所属会话"
                value={project}
                onChange={(e) => setProject(e.target.value)}
              >
                <option value="">选择已有会话</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
          </fieldset>
        </div>
        <div>
          <h2>计划</h2>
          <label>
            频率
            <select aria-label="频率" value={freq} onChange={(e) => setFreq(e.target.value as typeof freq)}>
              {Object.entries(frequencies).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {freq === 'custom' && (
            <div className="cadence">
              <label>
                每隔
                <input
                  required
                  type="number"
                  min={1}
                  max={999}
                  value={every || ''}
                  onChange={(e) => setEvery(Number(e.target.value))}
                />
              </label>
              <label>
                重复单位
                <select
                  aria-label="重复单位"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as typeof unit)}
                >
                  {Object.entries(units).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label>
            开始时间
            <input
              required
              type="datetime-local"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            时区
            <input required list="schedule-zones" value={zone} onChange={(e) => setZone(e.target.value)} />
          </label>
          <datalist id="schedule-zones">
            {Array.from(new Set([localZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])).map((z) => (
              <option key={z}>{z}</option>
            ))}
          </datalist>
          <label>
            通知（站内）
            <select
              aria-label="通知（站内）"
              value={notification}
              onChange={(e) => setNotification(e.target.value as typeof notification)}
            >
              <option value="important">重要更新</option>
              <option value="all">所有结果</option>
              <option value="none">静音</option>
            </select>
          </label>
          <label>
            模型
            <select
              aria-label="定时任务模型"
              value={model}
              onChange={(e) => setModel(e.target.value as typeof model)}
            >
              <option value="default">访客默认模型</option>
              {catalog.available.map((m) => (
                <option value={m} key={m}>
                  {MODEL_NAMES[m]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <footer>
          <small>按所选时区运行。主机休眠时可能延迟，错过的周期合并执行一次。</small>
          <button className="primary-action" disabled={busy}>
            <Plus size={15} />
            创建定时任务
          </button>
        </footer>
      </form>
      {message && <p role="status">{message}</p>}
      <h2>已保存的任务</h2>
      {rows.map((s) => (
        <article className="schedule-row" key={s.id}>
          <CalendarClock size={18} />
          <div>
            <b>{s.prompt}</b>
            <small>
              {s.target === 'new' ? '新聊天' : s.projectTitle} ·{' '}
              {s.frequency === 'once' ? '仅一次' : '每 ' + s.every + ' ' + units[s.frequency]} · {s.zone}
            </small>
            <small>
              {s.enabled
                ? '下次 ' + DateTime.fromMillis(s.nextAt!, { zone: s.zone }).toFormat('yyyy-MM-dd HH:mm')
                : s.lastAt && s.frequency === 'once'
                  ? '已执行'
                  : '已暂停'}
              {s.error ? ' · ' + s.error : ''}
            </small>
          </div>
          {(s.lastProjectId || s.projectId) && (
            <button onClick={() => go(s.lastProjectId || s.projectId)}>
              <MessagesSquare size={14} />
              查看会话
            </button>
          )}
          {(s.enabled || s.frequency !== 'once' || !s.lastAt) && (
            <button
              disabled={busy}
              onClick={() =>
                void action(() =>
                  api('/schedules/' + s.id, 'PUT', { action: s.enabled ? 'pause' : 'resume' }),
                )
              }
            >
              <Repeat2 size={14} />
              {s.enabled ? '暂停' : '恢复'}
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => void action(() => api('/schedules/' + s.id, 'PUT', { action: 'delete' }))}
          >
            移除
          </button>
        </article>
      ))}
      {!!notices.length && (
        <section>
          <h2>最近运行通知</h2>
          {notices.map((n) => (
            <article className="schedule-row" key={n.id}>
              <div>
                <b>{n.prompt}</b>
                <small>
                  {n.status === 'failed' ? '运行失败' : '已完成'} ·{' '}
                  {new Date(n.finishedAt).toLocaleString()}
                </small>
              </div>
              <button onClick={() => go(n.projectId)}>打开结果</button>
            </article>
          ))}
        </section>
      )}
      {!rows.length && <p>还没有定时任务。</p>}
    </>
  );
}
