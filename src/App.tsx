import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Puzzle,
  Settings2,
  CalendarClock,
  Activity,
  CircleAlert,
  FolderClosed,
  FolderOpen,
  Grid2X2,
  Menu,
  PanelLeftClose,
  Plus,
  Shapes,
  X,
} from 'lucide-react';
import type { Catalog, ModelChoice, Project } from '../shared/types.ts';
import { api, errorText } from './api.ts';
import { ControlRoom, pageNames, type ControlPage } from './ControlRoom.tsx';
import { connectionState } from './connection.ts';
import {
  defaultPreferences,
  type ContextMeter,
  type Preferences,
  type OutputMode,
  type Upload,
} from '../shared/workbench.ts';
import { Home, ProjectList } from './Home.tsx';
import { AppearancePicker } from './AppearancePicker.tsx';
import { Workspace } from './Workspace.tsx';

const readRoute = () =>
  location.pathname.startsWith('/project/')
    ? location.pathname.split('/')[2] || 'home'
    : location.hash === '#projects'
      ? 'library'
      : Object.hasOwn(pageNames, location.hash.slice(1))
        ? location.hash.slice(1)
        : 'home';
export default function App() {
  const [route, setRoute] = useState(readRoute),
    [projects, setProjects] = useState<Project[]>([]),
    [catalog, setCatalog] = useState<Catalog>({ defaultId: 'gpt-6.2-sol', available: [] });
  const [outputMode, setOutputMode] = useState<OutputMode>('auto');
  const [choice, setChoice] = useState<ModelChoice>('default'),
    [prompt, setPrompt] = useState(() => sessionStorage.getItem('draft:new') ?? ''),
    [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(''),
    [title, setTitle] = useState(''),
    [drawer, setDrawer] = useState(false),
    [focusTick, setFocusTick] = useState(0);
  const [prefs, setPrefs] = useState<Preferences>(defaultPreferences),
    [files, setFiles] = useState<Upload[]>([]),
    [connection, setConnection] = useState(connectionState);
  const creationKey = useRef<string | null>(null);
  const pending = useRef<{ signature: string; projectId: string; requestId: string } | null>(null);
  const [initialContext, setInitialContext] = useState<ContextMeter>();
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const listing = useRef(false),
    prefRevision = useRef(0),
    retryBoot = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshList = useCallback((): void => {
    if (listing.current) return;
    listing.current = true;
    const rev = prefRevision.current;
    clearTimeout(retryBoot.current);
    void api<{ projects: Project[]; catalog: Catalog; prefs: Preferences; initialContext: ContextMeter }>(
      '/bootstrap',
    )
      .then((d) => {
        setProjects(d.projects);
        if (rev === prefRevision.current) {
          setCatalog(d.catalog);
          setPrefs(d.prefs);
          setInitialContext(d.initialContext);
        }
        setNotice((n) => (n.includes('连接') ? '' : n));
        setWorkspaceReady(true);
      })
      .catch((e) => {
        setNotice(errorText(e));
        if (document.visibilityState === 'visible') retryBoot.current = setTimeout(refreshList, 5000);
      })
      .finally(() => {
        listing.current = false;
        if (rev !== prefRevision.current) refreshList();
      });
  }, []);
  const savePrefs = async (p: Preferences) => {
    const saved = await api<Preferences>('/settings', 'PUT', p);
    prefRevision.current++;
    setPrefs(saved);
    setInitialContext(undefined);
    refreshList();
    setCatalog((c) => ({ ...c, defaultId: saved.defaultModel }));
  };
  useEffect(() => {
    refreshList();
    const back = () => {
      setRoute(readRoute());
      setDrawer(false);
    };
    const restored = () => {
      if (document.visibilityState === 'visible') {
        setNotice('');
        refreshList();
      }
    };
    const status = () => setConnection(connectionState());
    window.addEventListener('popstate', back);
    window.addEventListener('hashchange', back);
    window.addEventListener('online', restored);
    window.addEventListener('focus', restored);
    document.addEventListener('visibilitychange', restored);
    window.addEventListener('atoms:connection', status);
    return () => {
      clearTimeout(retryBoot.current);
      window.removeEventListener('popstate', back);
      window.removeEventListener('hashchange', back);
      window.removeEventListener('online', restored);
      window.removeEventListener('focus', restored);
      document.removeEventListener('visibilitychange', restored);
      window.removeEventListener('atoms:connection', status);
    };
  }, [refreshList]);
  function go(r: string) {
    if (r !== route)
      history.pushState(
        {},
        '',
        r === 'home'
          ? '/'
          : r === 'library'
            ? '/#projects'
            : Object.hasOwn(pageNames, r)
              ? '/#' + r
              : '/project/' + r,
      );
    setRoute(r);
    setDrawer(false);
    setNotice('');
  }
  const changePrompt = (s: string) => {
    setPrompt(s);
    sessionStorage.setItem('draft:new', s);
  };
  async function create() {
    if (busy || (!prompt.trim() && !files.length)) return;
    const requestText = prompt.trim() || '请分析这些附件。';
    setBusy(true);
    setNotice('');
    try {
      const signature = JSON.stringify([requestText, choice, files, outputMode]);
      if (pending.current?.signature !== signature) {
        creationKey.current ??= crypto.randomUUID();
        const project = await api<Project>('/projects', 'POST', {
          title: requestText.slice(0, 34),
          requestId: creationKey.current,
        });
        pending.current = { signature, projectId: project.id, requestId: crypto.randomUUID() };
      }
      const { projectId, requestId } = pending.current;
      await api('/projects/' + projectId + '/runs', 'POST', {
        clientRequestId: requestId,
        baseVersionId: null,
        modelChoice: choice,
        prompt: requestText,
        outputMode,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        uploads: files,
      });
      pending.current = null;
      creationKey.current = null;
      setFiles([]);
      setOutputMode('auto');
      changePrompt('');
      refreshList();
      go(projectId);
    } catch (e) {
      setNotice(errorText(e));
      refreshList();
    } finally {
      setBusy(false);
    }
  }
  const control = Object.hasOwn(pageNames, route),
    work = route !== 'home' && route !== 'library' && !control,
    heading =
      route === 'home'
        ? '工作台'
        : route === 'library'
          ? '项目库'
          : control
            ? pageNames[route as ControlPage]
            : (projects.find((p) => p.id === route)?.title ?? title);
  function newApp() {
    go('home');
    setFocusTick((t) => t + 1);
  }
  return (
    <div className={'shell ' + (work ? 'is-work' : '')}>
      {drawer && <button className="shade" aria-label="关闭侧栏" onClick={() => setDrawer(false)} />}
      <aside className={'sidebar ' + (drawer ? 'shown' : '')}>
        <button className="brand" onClick={() => go('home')} aria-label="Atoms Studio 工作台">
          <img src="/mark.svg" alt="" />
          <span>
            Atoms <b>Studio</b>
          </span>
        </button>
        <button className="new-app" onClick={newApp}>
          <Plus size={17} />
          新建应用
        </button>
        <nav aria-label="主导航">
          <button className={route === 'home' ? 'selected' : ''} onClick={() => go('home')}>
            <Grid2X2 size={17} />
            工作台
          </button>
          <button className={route === 'library' ? 'selected' : ''} onClick={() => go('library')}>
            <FolderOpen size={17} />
            项目库
          </button>
          {(
            [
              ['plugins', Puzzle],
              ['schedules', CalendarClock],
              ['usage', Activity],
              ['settings', Settings2],
            ] as const
          ).map(([key, Icon]) => (
            <button
              key={key}
              className={route === key ? 'selected' : ''}
              title={pageNames[key]}
              onClick={() => go(key)}
            >
              <Icon size={17} />
              {pageNames[key]}
            </button>
          ))}
        </nav>
        <div className="recent-label">最近项目</div>
        <div className="sidebar-recent">
          {projects.length ? (
            projects.slice(0, 7).map((p) => (
              <button
                key={p.id}
                className={route === p.id ? 'selected' : ''}
                title={p.title}
                onClick={() => go(p.id)}
              >
                <FolderClosed size={14} />
                <span>{p.title}</span>
              </button>
            ))
          ) : (
            <p>还没有项目</p>
          )}
        </div>
        <div className="guest">
          <span className="guest-icon">访</span>
          <span>
            <b>访客工作区</b>
            <small>匿名会话</small>
          </span>
          <button
            className="icon-button mobile-close"
            aria-label="关闭侧栏"
            onClick={() => setDrawer(false)}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="crumb">
            <button className="icon-button menu-open" aria-label="打开侧栏" onClick={() => setDrawer(true)}>
              <Menu size={19} />
            </button>
            <Shapes size={16} />
            <span className="crumb-root">工作空间</span>
            <ChevronRight size={13} />
            <strong>{heading || '应用项目'}</strong>
          </div>
          <div className="workbench-actions">
            <AppearancePicker />
            <span className="service">
              <i className={catalog.available.length ? 'live-dot' : 'offline-dot'} />
              {catalog.available.length ? `${catalog.available.length} 个模型可用` : '模型未连接'}
            </span>
          </div>
        </header>
        {connection !== 'ready' && (
          <div className="connection-line" role="status">
            {connection === 'offline' ? '网络离线，正在等待连接…' : '正在重新连接工作台，草稿已保留…'}
          </div>
        )}
        {notice && (
          <div className="notice global-notice" role="alert">
            <CircleAlert size={16} />
            <span>{notice}</span>
            <button
              onClick={() => {
                setNotice('');
                refreshList();
              }}
            >
              刷新
            </button>
            <button aria-label="关闭提示" onClick={() => setNotice('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {route === 'home' ? (
          <Home
            initialContext={initialContext}
            projects={projects}
            prompt={prompt}
            setPrompt={changePrompt}
            catalog={catalog}
            choice={choice}
            setChoice={setChoice}
            outputMode={outputMode}
            setOutputMode={setOutputMode}
            busy={busy || !workspaceReady}
            open={go}
            submit={() => void create()}
            focusTick={focusTick}
            prefs={prefs}
            files={files}
            setFiles={setFiles}
          />
        ) : route === 'library' ? (
          <div className="library-content">
            <ProjectList projects={projects} open={go} library />
          </div>
        ) : control ? (
          <ControlRoom
            refresh={refreshList}
            key={route}
            page={route as ControlPage}
            prefs={prefs}
            catalog={catalog}
            projects={projects}
            save={savePrefs}
            go={go}
          />
        ) : !workspaceReady ? (
          <p className="inline-feedback">正在连接会话…</p>
        ) : (
          <Workspace
            prefs={prefs}
            key={route}
            id={route}
            catalog={catalog}
            refreshList={refreshList}
            onTitle={setTitle}
          />
        )}
      </main>
    </div>
  );
}
