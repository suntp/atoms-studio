import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Eye, MessageCircle, Smartphone } from 'lucide-react';
import type { PhoneStatus, PhoneTurn, Verdict } from '../shared/mobile.ts';
import { GuidanceMessages, MessageSend, useSendKeys } from './MessageSend.tsx';
import type { SendMode } from '../shared/types.ts';
import { AgentCard } from './RevisionCard.tsx';
import type { PickedElement, RevisionInput } from '../shared/revision.ts';
import type { StateSnapshot, VersionDetail } from '../shared/types.ts';
import { api, ApiError, errorText } from './api.ts';
import { AppearancePicker } from './AppearancePicker.tsx';
import { Answer, Sources } from './Answer.tsx';
import { Preview } from './Preview.tsx';
import { ReviewReceipt } from './MobilePairing.tsx';
type Active = Extract<PhoneStatus, { phase: 'active' }>;
const noop = () => {};
function PhonePreview({ id, status, reload }: { id: string; status: Active; reload: () => void }) {
  const [detail, setDetail] = useState<VersionDetail | null>(null),
    [error, setError] = useState(''),
    [failed, setFailed] = useState(false),
    [verdict, setVerdict] = useState<Verdict>('pass'),
    [note, setNote] = useState(''),
    [picking, setPicking] = useState(false),
    [picked, setPicked] = useState<{ element: PickedElement; state: StateSnapshot } | null>(null),
    [action, setAction] = useState<RevisionInput['action']>('auto'),
    [expectedText, setExpected] = useState(''),
    [busy, setBusy] = useState(false),
    [booted, setBooted] = useState(false),
    [attempt, retry] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const submission = useRef({ key: '', signature: '' });
  const pick = (element: PickedElement, state: StateSnapshot) => {
    setPicked({ element, state });
    setPicking(false);
    setVerdict('changes');
  };
  useEffect(() => {
    let live = true;
    setDetail(null);
    setBooted(false);
    setFailed(false);
    setError('');
    if (status.versionId)
      api<VersionDetail>('/mobile/' + id + '/preview')
        .then((v) => {
          if (live && v.version.id === status.versionId) setDetail(v);
        })
        .catch((e) => {
          if (live) {
            setError(errorText(e));
            setFailed(true);
            reload();
          }
        });
    return () => {
      live = false;
    };
  }, [id, status.versionId, attempt, reload]);
  const report = async () => {
    if (!host.current || !detail || busy || status.versionId !== detail.version.id || !booted) return;
    const rect = host.current.querySelector('iframe')?.getBoundingClientRect();
    if (!rect) return;
    setBusy(true);
    setError('');
    try {
      if (verdict === 'changes' && !picked) return;
      const body = {
        versionId: detail.version.id,
        verdict,
        note,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        expectedRevision: status.review?.revision ?? 0,
        ...(verdict === 'changes' && picked
          ? {
              element: picked.element,
              state: picked.state.value,
              action,
              expectedText,
              zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            }
          : {}),
      };
      const signature = JSON.stringify(body);
      if (signature !== submission.current.signature)
        submission.current = { key: crypto.randomUUID(), signature };
      await api('/mobile/' + id + '/review', 'PUT', { ...body, requestId: submission.current.key });
      setPicked(null);
      setVerdict('pass');
      setExpected('');
      setNote('');
      reload();
    } catch (e) {
      setError(errorText(e));
      reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="phone-preview">
      <h2>{detail ? 'v' + detail.version.number + ' · ' + detail.version.title : '项目预览'}</h2>
      {!status.versionId ? (
        <p>首个网页版本生成后可以在这里试用。</p>
      ) : (
        <>
          <p>
            预览中的业务数据供本机试用。
            {status.permission === 'control' ? '验收意见会保存到当前版本。' : ''}
          </p>
          {status.permission === 'control' && (
            <div className="phone-pick">
              <button
                type="button"
                className="pick-button"
                aria-pressed={picking}
                disabled={!booted || busy}
                onClick={() => {
                  setPicking(!picking);
                  setVerdict('changes');
                }}
              >
                <Eye size={15} />
                {picking ? '取消点选' : picked ? '重新点选元素' : '点选需调整的元素'}
              </button>
              {picking && <small role="status">轻点下方预览中的目标</small>}
              {picked && !picking && (
                <small>
                  {picked.element.tag} · {picked.element.text || picked.element.selector}
                </small>
              )}
            </div>
          )}
          <div className="phone-frame" ref={host}>
            {detail ? (
              <Preview
                data={detail}
                historical
                picking={picking}
                onPick={status.permission === 'control' ? pick : undefined}
                busy={false}
                onStatus={noop}
                onError={setError}
                onAudit={noop}
                inspection={false}
                onSaved={async () => {}}
                onReady={() => setBooted(true)}
              />
            ) : (
              <p>{failed ? '预览未载入' : '正在载入预览…'}</p>
            )}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="notice">
          {error}
          {failed && <button onClick={() => retry((n) => n + 1)}>重试</button>}
        </p>
      )}
      {!!status.revisionTask?.length && (
        <section className="phone-workflow">
          <h3>最近的修订任务</h3>
          {status.revisionTask.map((step) => (
            <AgentCard
              key={step.id}
              agent={step.agent}
              status={step.status}
              trace={step.trace}
              error={step.error}
            />
          ))}
        </section>
      )}
      {status.review && <ReviewReceipt review={status.review} />}
      {detail && status.permission === 'control' && (
        <form
          className="phone-review"
          onSubmit={(e) => {
            e.preventDefault();
            void report();
          }}
        >
          <h3>提交 v{detail.version.number} 验收</h3>
          <label>
            验收结果
            <select
              value={verdict}
              onChange={(e) => {
                const v = e.target.value as Verdict;
                setVerdict(v);
                setPicking(v === 'changes' && !picked);
              }}
            >
              <option value="pass">通过</option>
              <option value="changes">需调整</option>
            </select>
          </label>
          {verdict === 'changes' && (
            <>
              {!picked && <p>先在上方预览中点选需调整的元素。</p>}
              <label>
                复测动作
                <select value={action} onChange={(e) => setAction(e.target.value as RevisionInput['action'])}>
                  <option value="auto">由验收 Agent 根据备注选择</option>
                  <option value="inspect">检查元素的文字、样式和布局</option>
                  <option value="click">点按目标，再检查页面变化</option>
                </select>
              </label>
              <label>
                预期出现的文字（可选）
                <input maxLength={160} value={expectedText} onChange={(e) => setExpected(e.target.value)} />
              </label>
            </>
          )}
          <label>
            验收备注
            <textarea
              maxLength={500}
              rows={2}
              required={verdict === 'changes'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={verdict === 'changes' ? '说明复现位置和期望效果' : '可填写本次检查了什么'}
            />
          </label>
          <button
            className="primary-action"
            disabled={!booted || busy || (verdict === 'changes' && (!note.trim() || !picked))}
          >
            <Check size={15} />
            {verdict === 'changes' ? '提交需调整并创建修订任务' : '保存验收结果'}
          </button>
        </form>
      )}
    </section>
  );
}
export function PhoneProject({ id }: { id: string }) {
  const [sendMode, setSendMode] = useState<SendMode>('queue');
  const sendKeys = useSendKeys();
  const base = '/mobile/' + id,
    [status, setStatus] = useState<PhoneStatus | null>(null),
    [ended, setEnded] = useState(''),
    [error, setError] = useState(''),
    [network, setNetwork] = useState(''),
    [turns, setTurns] = useState<PhoneTurn[]>([]),
    [tab, setTab] = useState<'chat' | 'preview'>('chat'),
    [draft, setDraft] = useState(''),
    [posting, setPosting] = useState(false);
  const secret = useRef(location.hash.slice(1)),
    stamp = useRef(''),
    request = useRef<{
      text: string;
      key: string;
      base: string | null;
      mode: SendMode;
      steer: string | null;
    } | null>(null),
    refresh = useRef<() => void>(noop),
    alive = useRef(true);
  const transcript = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  useEffect(() => {
    const el = transcript.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [turns, tab]);
  const reload = useCallback(() => refresh.current(), []);
  function forgetInvite() {
    secret.current = '';
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }
  const end = useCallback((message: string) => {
    setStatus(null);
    setTurns([]);
    setDraft('');
    stamp.current = '';
    request.current = null;
    setEnded(message);
    setError('');
    setNetwork('');
  }, []);
  useEffect(() => {
    let live = true,
      running = false,
      again = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      done = false;
    alive.current = true;
    async function poll() {
      if (!live || done) return;
      clearTimeout(timer);
      if (running) {
        again = true;
        return;
      }
      running = true;
      let delay = 2800;
      try {
        if (!document.hidden) {
          const next = await api<PhoneStatus>(base);
          if (!live) return;
          if (next.phase !== 'invited') forgetInvite();
          setEnded('');
          setStatus(next);
          if (next.phase === 'active' && stamp.current !== next.stamp) {
            const messages = await api<PhoneTurn[]>(base + '/turns');
            if (!live) return;
            setTurns(messages);
            stamp.current = next.stamp;
          }
          if (next.phase === 'active' && !next.busy) delay = 4500;
          setNetwork('');
        }
      } catch (e) {
        if (live) {
          if (e instanceof ApiError && [403, 404, 410].includes(e.status)) {
            done = true;
            forgetInvite();
            end(errorText(e));
          } else setNetwork(errorText(e));
        }
      } finally {
        running = false;
        if (live && !done) {
          const soon = again;
          again = false;
          timer = setTimeout(poll, soon ? 0 : delay);
        }
      }
    }
    refresh.current = () => void poll();
    const visible = () => {
      if (!document.hidden) void poll();
    };
    void poll();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    return () => {
      alive.current = false;
      live = false;
      refresh.current = noop;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
    };
  }, [base, end]);
  useEffect(() => {
    if (!status) return;
    const timeout = setTimeout(() => {
      end('本次授权已到期，请在桌面重新配对。');
      reload();
    }, status.validFor + 50);
    return () => clearTimeout(timeout);
  }, [status, reload, end]);
  async function claim() {
    if (posting || !secret.current) return;
    setPosting(true);
    setError('');
    try {
      const s = await api<PhoneStatus>(base + '/claim', 'POST', { secret: secret.current });
      if (alive.current) {
        forgetInvite();
        setStatus(s);
        reload();
      }
    } catch (e) {
      setError(errorText(e));
      reload();
    } finally {
      if (alive.current) setPosting(false);
    }
  }
  async function send(suggested?: string) {
    const text = (suggested ?? draft).trim();
    if (!text || posting || status?.phase !== 'active' || status.permission !== 'control') return;
    setPosting(true);
    setError('');
    if (request.current?.text !== text || request.current.mode !== sendMode)
      request.current = {
        text,
        key: crypto.randomUUID(),
        base: status.versionId,
        mode: sendMode,
        steer: sendMode === 'immediate' ? status.activeId : null,
      };
    const pending = request.current;
    try {
      await api(base + '/messages', 'POST', {
        text,
        requestId: pending.key,
        baseId: pending.base,
        ...(pending.steer ? { steerRunId: pending.steer } : {}),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (alive.current) {
        request.current = null;
        setDraft('');
        reload();
      }
    } catch (e) {
      if (alive.current) {
        if (e instanceof ApiError && e.status === 409) request.current = null;
        setError(errorText(e));
        reload();
      }
    } finally {
      if (alive.current) setPosting(false);
    }
  }
  const active = status?.phase === 'active' ? status : null;
  return (
    <main className="phone-page">
      <header className="phone-header">
        <div>
          <img alt="" src="/mark.svg" width="30" height="30" />
          <b>Atoms Studio</b>
          <span>手机接续</span>
        </div>
        <AppearancePicker />
      </header>
      {!active ? (
        <section className="phone-pair-card">
          <Smartphone size={28} />
          <h1>{ended ? '连接已结束' : status?.phase === 'claimed' ? '等待桌面确认' : '连接云端项目'}</h1>
          {ended ? (
            <p role="status">{ended}</p>
          ) : status?.phase === 'invited' ? (
            <>
              <p>
                {secret.current ? '申请连接后，请在桌面核对配对数字。' : '请扫描桌面上当前显示的完整二维码。'}
              </p>
              <button
                className="primary-action"
                disabled={posting || !secret.current}
                onClick={() => void claim()}
              >
                申请连接
              </button>
            </>
          ) : status?.phase === 'claimed' ? (
            <>
              <strong className="pair-code">{status.code}</strong>
              <p>在桌面确认这组数字并选择权限。</p>
            </>
          ) : (
            <p>正在连接…</p>
          )}
        </section>
      ) : (
        <>
          <section className="phone-project-heading">
            <h1>{active.title}</h1>
            <small>
              {active.permission === 'control' ? '可续聊与验收' : '仅查看'} ·{' '}
              {active.busy ? '云端执行中' : '已同步'}
            </small>
          </section>
          <nav className="phone-tabs" aria-label="手机项目视图">
            <button aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>
              <MessageCircle size={16} />
              对话
            </button>
            <button aria-pressed={tab === 'preview'} onClick={() => setTab('preview')}>
              <Eye size={16} />
              预览与验收
            </button>
          </nav>
          {tab === 'preview' ? (
            <PhonePreview key={active.versionId ?? 'empty'} id={id} status={active} reload={reload} />
          ) : (
            <section className="phone-chat">
              <div
                ref={transcript}
                className="phone-turns"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
              >
                {!turns.length && <p>这里会显示本项目最近的对话。</p>}
                {turns.map((r) => (
                  <article key={r.id}>
                    <div className="phone-question">{r.agent ? r.agent.note : r.prompt}</div>
                    <GuidanceMessages items={r.guidance} closed={!!r.finishedAt} />
                    {r.agent && <AgentCard agent={r.agent} status={r.status} error={r.error} />}
                    <small>
                      {r.waiting
                        ? '排队中'
                        : r.finishedAt
                          ? new Date(r.finishedAt).toLocaleTimeString()
                          : r.progress}
                    </small>
                    {(r.reportBody || r.summary || r.liveText) && (
                      <Answer
                        text={r.reportBody || r.summary || r.liveText}
                        diagrams
                        streaming={!r.finishedAt}
                      />
                    )}
                    {r.error && <p className="notice">{r.error}</p>}
                    {r.question && active.permission === 'control' && (
                      <div className="clarify-options">
                        {r.question.options.map((x) => (
                          <button key={x} disabled={posting} onClick={() => void send(x)}>
                            {x}
                          </button>
                        ))}
                      </div>
                    )}
                    <Sources sources={r.sources} />
                  </article>
                ))}
              </div>
              {active.permission === 'control' && (
                <form
                  className="phone-compose"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                >
                  <textarea
                    aria-label="手机追加消息"
                    {...sendKeys}
                    rows={2}
                    maxLength={3000}
                    disabled={posting}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="补充需求，继续这个项目…"
                  />
                  <div className="phone-send-actions">
                    <MessageSend
                      phone
                      busy={active.busy}
                      ready={!posting && !!draft.trim()}
                      mode={sendMode}
                      change={setSendMode}
                      posting={posting}
                      label="发送消息"
                    />
                  </div>
                </form>
              )}
            </section>
          )}
        </>
      )}
      {(error || network) && (
        <div className="notice" role="alert">
          {error || network}
          <button onClick={reload}>重新连接</button>
        </div>
      )}
    </main>
  );
}
