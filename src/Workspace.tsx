import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  CheckCircle2,
  CircleAlert,
  Code2,
  Eye,
  Wrench,
  ScanEye,
  History,
  LoaderCircle,
  Maximize2,
  Monitor,
  RefreshCw,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import type { SendMode, Catalog, ModelChoice, ProjectDetail, Run, VersionDetail } from '../shared/types.ts';
import { MODEL_NAMES, terminal } from '../shared/types.ts';
import { api, ApiError, errorText, shortDate } from './api.ts';
import { GuidanceMessages } from './MessageSend.tsx';
import { AgentCard } from './RevisionCard.tsx';
import { MobilePairing } from './MobilePairing.tsx';
import { RunTiming } from './RunTiming.tsx';
import { Answer, Sources } from './Answer.tsx';
import { ProjectTools } from './ProjectTools.tsx';
import type { Preferences, Upload, UiAudit } from '../shared/workbench.ts';
import { Composer } from './Composer.tsx';
import { Preview, type PreviewControl } from './Preview.tsx';

const SourceExplorer = lazy(() =>
  import('./SourceExplorer.tsx').then((m) => ({ default: m.SourceExplorer })),
);

type Props = {
  prefs: Preferences;
  id: string;
  catalog: Catalog;
  refreshList: () => void;
  onTitle: (s: string) => void;
};
const stages: Record<Run['status'], string> = {
  queued: '排队中',
  generating: '正在生成',
  validating: '正在校验',
  repairing: '正在修订',
  succeeded: '已生成',
  failed: '生成失败',
};
export function Workspace({ id, catalog, refreshList, onTitle, prefs }: Props) {
  const [files, setFiles] = useState<Upload[]>([]),
    [toolsOpen, setToolsOpen] = useState(false),
    [audit, setAudit] = useState<UiAudit | null>(null),
    [showAudit, setShowAudit] = useState(false);
  const refreshing = useRef(false),
    refreshAgain = useRef(false),
    followOutput = useRef(true);
  const [detail, setDetail] = useState<ProjectDetail | null>(null),
    [error, setError] = useState(''),
    [network, setNetwork] = useState('');
  const [draft, setDraft] = useState(() => sessionStorage.getItem('draft:' + id) ?? ''),
    [choice, setChoice] = useState<ModelChoice>('default'),
    [posting, setPosting] = useState(false);
  const [history, setHistory] = useState(false),
    [pinned, setPinned] = useState<string | null>(null),
    [version, setVersion] = useState<VersionDetail | null>(null);
  const [tab, setTab] = useState<'preview' | 'code'>('preview'),
    [mobile, setMobile] = useState<'chat' | 'preview'>('chat');
  const [phone, setPhone] = useState(false),
    [epoch, setEpoch] = useState(0),
    [save, setSave] = useState(''),
    [frameError, setFrameError] = useState('');
  const [expanded, setExpanded] = useState(false),
    preview = useRef<PreviewControl>(null),
    scroll = useRef<HTMLDivElement>(null),
    requestOrder = useRef(0);
  const initial = useRef(true),
    wasActive = useRef(false),
    head = useRef<string | null>(null),
    choiceChanged = useRef(false),
    alive = useRef(true);
  const request = useRef<{
    signature: string;
    id: string;
    base: string | null;
    enqueue: boolean;
    steer: string | null;
  } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      requestOrder.current++;
    };
  }, []);
  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    refreshing.current = true;
    const order = ++requestOrder.current;
    try {
      const result = await api<ProjectDetail>('/projects/' + id);
      if (!alive.current || order !== requestOrder.current) return;
      setDetail((previous) => {
        if (!previous) return result;
        const first = result.runs[0],
          last = result.versions.at(-1);
        const runIndex = first ? previous.runs.findIndex((r) => r.id === first.id) : -1,
          versionIndex = last ? previous.versions.findIndex((v) => v.id === last.id) : -1;
        return {
          ...result,
          ...(runIndex >= 0 && {
            runs: [...previous.runs.slice(0, runIndex), ...result.runs],
            olderRuns: previous.olderRuns,
          }),
          ...(versionIndex >= 0 && {
            versions: [...result.versions, ...previous.versions.slice(versionIndex + 1)],
            olderVersions: previous.olderVersions,
          }),
        };
      });
      setNetwork('');
      onTitle(result.project.title);
      if (!choiceChanged.current) setChoice(result.project.modelChoice);
      if (head.current !== result.project.currentId) {
        if (wasActive.current || initial.current) {
          setPinned(null);
          setMobile('preview');
        }
        head.current = result.project.currentId;
        refreshList();
      }
      if (wasActive.current && !result.activeId) refreshList();
      wasActive.current = !!result.activeId;
      initial.current = false;
    } catch (e) {
      if (alive.current && order === requestOrder.current) setNetwork(errorText(e));
    } finally {
      refreshing.current = false;
      if (refreshAgain.current && alive.current) {
        refreshAgain.current = false;
        void refresh();
      }
    }
  }, [id, onTitle, refreshList]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    const restore = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('online', restore);
    window.addEventListener('focus', restore);
    document.addEventListener('visibilitychange', restore);
    return () => {
      window.removeEventListener('online', restore);
      window.removeEventListener('focus', restore);
      document.removeEventListener('visibilitychange', restore);
    };
  }, [refresh]);
  useEffect(() => {
    const id = detail?.activeId;
    if (!id && !network) return;
    let last = 0,
      ended = false,
      settle: ReturnType<typeof setTimeout> | undefined;
    const stream = id ? new EventSource('/api/runs/' + id + '/stream') : null;
    stream?.addEventListener('snapshot', (event: MessageEvent) => {
      if (ended) return;
      let run: Run & { context?: ProjectDetail['context'] };
      try {
        run = JSON.parse(event.data);
      } catch {
        return;
      }
      last = Date.now();
      setDetail((d) =>
        d
          ? {
              ...d,
              context: run.context ?? d.context,
              runs: d.runs.map((r) => (r.id === run.id ? run : r)),
            }
          : d,
      );
      setNetwork('');
      if (terminal(run.status)) {
        stream?.close();
        settle = setTimeout(() => void refresh(), 300);
      }
    });
    if (stream)
      stream.onerror = () => {
        if (!ended) {
          last = 0;
          void refresh();
        }
      };
    const timer = window.setInterval(() => {
      if (!ended && Date.now() - last > 3000 && document.visibilityState === 'visible') void refresh();
    }, 3500);
    return () => {
      ended = true;
      stream?.close();
      clearInterval(timer);
      clearTimeout(settle);
    };
  }, [detail?.activeId, !!network, refresh]);
  useEffect(() => {
    const el = scroll.current;
    if (el && followOutput.current) el.scrollTop = el.scrollHeight;
  }, [detail?.runs.length, detail?.runs.at(-1)?.revision]);
  useEffect(() => {
    if (!expanded && !history) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpanded(false);
        setHistory(false);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [expanded, history]);
  useEffect(() => {
    const next = detail?.nextScheduledAt;
    if (!next || detail?.activeId) return;
    const timer = setTimeout(
      () => {
        if (document.visibilityState === 'visible') void refresh();
      },
      Math.min(2147483647, Math.max(10000, next - Date.now() + 10500)),
    );
    return () => clearTimeout(timer);
  }, [detail?.nextScheduledAt, detail?.activeId, detail, refresh]);
  const selected = pinned ?? detail?.project.currentId ?? null;
  const reportSources = version?.version.id === selected ? version.sources : null;
  useEffect(() => {
    let keep = true;
    setAudit(null);
    setShowAudit(false);
    setVersion(null);
    setFrameError('');
    setSave('');
    if (selected)
      api<VersionDetail>('/versions/' + selected)
        .then((v) => {
          if (keep) setVersion(v);
        })
        .catch((e) => {
          if (keep) setFrameError(errorText(e));
        });
    return () => {
      keep = false;
    };
  }, [selected, epoch]);
  const isHistory = !!selected && selected !== detail?.project.currentId;
  const changeDraft = (v: string) => {
    setDraft(v);
    sessionStorage.setItem('draft:' + id, v);
  };
  async function submit(suggested?: string, mode: SendMode = 'queue') {
    if ((!suggested && !draft.trim() && !files.length) || posting || !detail) return;
    followOutput.current = true;
    setPosting(true);
    setError('');
    try {
      await preview.current?.flush();
      const prompt = suggested || draft.trim() || '请分析这些附件。',
        baseVersionId = detail.project.currentId,
        signature = JSON.stringify([prompt, choice, files, mode]);
      if (request.current?.signature !== signature)
        request.current = {
          signature,
          id: crypto.randomUUID(),
          base: baseVersionId,
          enqueue: !!detail.activeId,
          steer: mode === 'immediate' ? detail.activeId : null,
        };
      const steer = request.current.steer;
      await api('/projects/' + id + '/runs' + (steer ? '/' + steer + '/guidance' : ''), 'POST', {
        prompt,
        modelChoice: choice,
        baseVersionId: request.current.base,
        clientRequestId: request.current.id,
        enqueue: true,
        followLatest: request.current.enqueue,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        uploads: files,
      });
      request.current = null;
      setFiles([]);
      changeDraft('');
      setPinned(null);
      wasActive.current = true;
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) request.current = null;
      setError(errorText(e));
      await refresh();
    } finally {
      if (alive.current) setPosting(false);
    }
  }
  async function moreHistory(kind: 'turns' | 'versions') {
    const before = kind === 'turns' ? detail?.olderRuns : detail?.olderVersions;
    if (!before) return;
    const path = '/projects/' + id + '/' + kind + '?before=' + encodeURIComponent(before);
    try {
      if (kind === 'turns') {
        const page = await api<{ items: Run[]; next: string | null }>(path);
        followOutput.current = false;
        setDetail((d) =>
          d?.olderRuns === before ? { ...d, runs: [...page.items, ...d.runs], olderRuns: page.next } : d,
        );
      } else {
        const page = await api<{ items: ProjectDetail['versions']; next: string | null }>(path);
        setDetail((d) =>
          d?.olderVersions === before
            ? { ...d, versions: [...d.versions, ...page.items], olderVersions: page.next }
            : d,
        );
      }
    } catch (e) {
      setError(errorText(e));
    }
  }
  async function chooseVersion(key: string | null) {
    try {
      await preview.current?.flush();
      setPinned(key);
      setHistory(false);
      setTab('preview');
      setMobile('preview');
    } catch (e) {
      setError(errorText(e));
    }
  }
  const busy = posting || !!detail?.activeId,
    latest = detail?.runs.at(-1);
  return (
    <section
      className={
        'workspace mobile-' +
        mobile +
        (expanded ? ' expanded' : '') +
        (!selected && detail?.runs.length ? ' chat-only' : '')
      }
    >
      {toolsOpen && <ProjectTools id={id} installed={prefs.installed} close={() => setToolsOpen(false)} />}

      <div className="mobile-switch">
        <button className={mobile === 'chat' ? 'active' : ''} onClick={() => setMobile('chat')}>
          对话
        </button>
        <button className={mobile === 'preview' ? 'active' : ''} onClick={() => setMobile('preview')}>
          预览
        </button>
      </div>
      <aside className="chat-pane">
        <div className="pane-label">
          <span className="small-logo">
            <Sparkles size={15} />
          </span>
          <h2>构建对话</h2>
          <MobilePairing project={id} version={selected} onActivity={refresh} />
          {(prefs.installed.includes('files') || prefs.installed.includes('terminal')) && (
            <button className="chat-tools" aria-label="项目工具" onClick={() => setToolsOpen(true)}>
              <Wrench size={15} />
              工具
            </button>
          )}
        </div>
        <div
          className="conversation"
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget;
            followOutput.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
          }}
        >
          {network && (
            <div className="notice" role="alert">
              {network}
              <button onClick={() => void refresh()}>重新连接</button>
            </div>
          )}
          {!detail?.runs.length && (
            <div className="chat-empty">
              <Sparkles size={24} />
              <h3>写下第一条需求</h3>
              <p>从你想解决的问题开始。</p>
            </div>
          )}
          {detail?.olderRuns && (
            <button className="current-link" onClick={() => void moreHistory('turns')}>
              加载更早的对话
            </button>
          )}
          {detail?.runs.map((run) => (
            <article className="chat-turn" key={run.id}>
              <div className="chat-meta">
                {run.agent ? '手机修订任务' : '你'} <time>{shortDate(run.createdAt)}</time>
              </div>
              <div className="user-bubble">
                {run.agent ? run.agent.note : run.prompt}
                {run.attachments?.length > 0 && <small>{run.attachments.join(' · ')}</small>}
              </div>
              <GuidanceMessages items={run.guidance} closed={terminal(run.status)} />
              <div className="assistant-name">
                <img src="/mark.svg" alt="" />
                {run.agent
                  ? run.agent.role === 'builder'
                    ? '构建 Agent'
                    : '验收 Agent'
                  : run.manual
                    ? '网页编辑'
                    : 'Atoms'}{' '}
                <small>
                  {run.manual
                    ? '手动保存'
                    : run.trace[0]?.key === 'status-snapshot'
                      ? '项目任务记录'
                      : MODEL_NAMES[run.model]}
                </small>
              </div>
              {run.agent && <AgentCard agent={run.agent} status={run.status} error={run.error} />}
              {!run.agent && (
                <div className={'run-result ' + (run.status === 'failed' ? 'is-error' : '')} role="status">
                  {run.status === 'failed' ? (
                    <CircleAlert size={15} />
                  ) : run.status === 'succeeded' ? (
                    <CheckCircle2 size={15} />
                  ) : (
                    <LoaderCircle size={15} className="spin" />
                  )}
                  <b>
                    {run.status === 'succeeded'
                      ? run.kind === 'clarify'
                        ? '等待澄清'
                        : run.kind === 'report'
                          ? '深度报告已完成'
                          : run.kind === 'chat'
                            ? '已回复'
                            : '已生成'
                      : stages[run.status]}
                  </b>
                </div>
              )}
              <RunTiming run={run} />
              <details
                key={run.id + (terminal(run.status) ? '-done' : '-live')}
                open={!terminal(run.status)}
                className="run-trace"
              >
                <summary>
                  处理进度 <span>{run.trace.length}</span>
                </summary>
                <ol>
                  {run.trace.map((step) => (
                    <li key={step.key}>{step.label}</li>
                  ))}
                </ol>
              </details>
              {run.reasoningSummary && (
                <details className="reasoning-summary" open={!terminal(run.status)}>
                  <summary>思考摘要</summary>
                  <p>{run.reasoningSummary}</p>
                </details>
              )}
              {(run.summary || run.liveText) && (
                <Answer
                  text={run.summary || run.liveText}
                  diagrams={prefs.installed.includes('diagrams')}
                  streaming={!terminal(run.status)}
                />
              )}
              {run.reportBody && (
                <details className="report-transcript">
                  <summary>阅读完整报告与引用</summary>
                  <Answer text={run.reportBody} diagrams={prefs.installed.includes('diagrams')} />
                </details>
              )}
              {run.question && (
                <div className="clarify-options">
                  {run.question.options.map((x) => (
                    <button key={x} disabled={posting || isHistory} onClick={() => void submit(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              )}
              <Sources sources={run.sources ?? []} />
              {run.error && <p className="assistant-text">{run.error}</p>}
              {run.versionId && (
                <button className="version-link" onClick={() => void chooseVersion(run.versionId!)}>
                  <Eye size={14} />
                  查看 v{detail.versions.find((v) => v.id === run.versionId)?.number}
                  <ArrowDown size={12} />
                </button>
              )}
              {run.status === 'failed' && !run.agent && (
                <button
                  className="version-link"
                  onClick={() => {
                    changeDraft(run.prompt);
                    setError('');
                  }}
                >
                  重新编辑需求
                </button>
              )}
            </article>
          ))}
        </div>
        <div className="chat-compose">
          {error && (
            <div className="notice" role="alert">
              {error}
              <button aria-label="关闭提示" onClick={() => setError('')}>
                <X size={13} />
              </button>
            </div>
          )}
          <Composer
            value={draft}
            onChange={changeDraft}
            choice={choice}
            onChoice={(c) => {
              choiceChanged.current = true;
              setChoice(c);
            }}
            catalog={catalog}
            disabled={posting || !detail || isHistory}
            queue={!!detail?.activeId}
            activeModel={detail?.runs.find((r) => r.id === detail.activeId)?.model}
            compact
            files={files}
            setFiles={setFiles}
            documents={prefs.installed.includes('documents')}
            meter={detail?.context}
            contextMax={prefs.models[choice === 'default' ? catalog.defaultId : choice].context}
            onSubmit={(mode) => void submit(undefined, mode)}
          />
          {isHistory && (
            <button className="current-link" onClick={() => void chooseVersion(null)}>
              回到当前版本继续修改
            </button>
          )}
        </div>
      </aside>
      <div className="canvas-pane">
        <div className="canvas-toolbar">
          <div className="view-tabs">
            <button className={tab === 'preview' ? 'active' : ''} onClick={() => setTab('preview')}>
              <Eye size={15} />
              预览
            </button>
            <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
              <Code2 size={15} />
              源码
            </button>
          </div>
          <div className="canvas-tools">
            {prefs.installed.includes('inspection') && (
              <button
                className="icon-button"
                disabled={!version}
                title="检查实际渲染"
                aria-label="检查实际渲染"
                onClick={() => {
                  setShowAudit(!showAudit);
                  preview.current?.inspect();
                }}
              >
                <ScanEye size={16} />
              </button>
            )}
            <button
              className="icon-button desktop-tool"
              title="切换预览尺寸"
              aria-label="切换预览尺寸"
              onClick={() => setPhone(!phone)}
            >
              {phone ? <Smartphone size={16} /> : <Monitor size={16} />}
            </button>
            <button
              className="icon-button"
              title="刷新预览"
              aria-label="刷新预览"
              disabled={!selected}
              onClick={() => setEpoch((x) => x + 1)}
            >
              <RefreshCw size={15} />
            </button>
            <button className="history-toggle" onClick={() => setHistory(!history)} aria-expanded={history}>
              <History size={15} />
              <span>历史</span>
            </button>
            <button
              className="icon-button desktop-tool"
              title="切换宽屏"
              aria-label="切换宽屏"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <X size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
        </div>
        {!!reportSources?.length && tab === 'preview' && (
          <details className="preview-sources">
            <summary>打开报告来源（{reportSources.length}）</summary>
            <Sources sources={reportSources} />
          </details>
        )}
        {history && (
          <div className="history-pop">
            <div className="section-head">
              <h3>版本历史</h3>
              <button className="icon-button" aria-label="关闭历史" onClick={() => setHistory(false)}>
                <X size={15} />
              </button>
            </div>
            {!detail?.versions.length && <p>生成成功后将在这里保存版本。</p>}
            {detail?.versions.map((v) => (
              <button
                key={v.id}
                className={selected === v.id ? 'selected' : ''}
                onClick={() => void chooseVersion(v.id)}
              >
                <span className="version-num">v{v.number}</span>
                <span>
                  <b>{v.title}</b>
                  <small>
                    {v.model} · {shortDate(v.createdAt)}
                  </small>
                </span>
                {selected === v.id && <Check size={15} />}
              </button>
            ))}
            {detail?.olderVersions && (
              <button onClick={() => void moreHistory('versions')}>加载更早的版本</button>
            )}
          </div>
        )}
        {version && (
          <div className="document-bar">
            <span>
              <i className="live-dot" />
              {version.artifact.title}
            </span>
            <small>
              v{version.version.number} · {isHistory ? '历史试用' : save || '当前版本'}
              {version.artifact.source?.reactRuntime && ' · React + TypeScript'}
            </small>
            {isHistory && <button onClick={() => void chooseVersion(null)}>回到当前版</button>}
          </div>
        )}
        {showAudit && (
          <div className="audit-line" role="status">
            {audit
              ? '视口 ' +
                audit.width +
                ' × ' +
                audit.height +
                ' · ' +
                (audit.overflow ? '有横向溢出' : '无横向溢出') +
                ' · ' +
                audit.controls +
                ' 个控件 · ' +
                audit.unlabelled +
                ' 个缺少名称'
              : '正在测量浏览器预览…'}
          </div>
        )}
        {frameError && (
          <div className="notice frame-notice" role="alert">
            {frameError}
            <button onClick={() => setEpoch((x) => x + 1)}>重新载入</button>
          </div>
        )}
        <div className={'surface ' + (phone ? 'phone-surface' : '')} hidden={tab !== 'preview'}>
          {version ? (
            <Preview
              ref={preview}
              key={version.version.id + ':' + epoch}
              data={version}
              historical={isHistory}
              busy={busy}
              onSaved={async () => {
                setPinned(null);
                await refresh();
                refreshList();
              }}
              onStatus={setSave}
              onError={setFrameError}
              inspection={prefs.installed.includes('inspection')}
              onAudit={setAudit}
            />
          ) : (
            <div className="canvas-empty">
              <span className="empty-orbit">
                <img src="/mark.svg" alt="" />
              </span>
              <h3>{busy ? '正在构建你的应用' : selected ? '正在载入预览' : '应用预览'}</h3>
              <p>
                {busy
                  ? (latest?.trace.at(-1)?.label ?? '准备执行')
                  : selected
                    ? '读取已保存的版本'
                    : '生成完成后，在这里直接使用你的应用。'}
              </p>
              {busy && <div className="activity-line" />}
            </div>
          )}
        </div>
        {tab === 'code' && (
          <Suspense fallback={<p>正在载入源码…</p>}>
            <SourceExplorer
              key={version?.version.id}
              files={version?.artifact.source?.files ?? []}
              title={version?.artifact.title ?? 'project'}
            />
          </Suspense>
        )}
      </div>
    </section>
  );
}
