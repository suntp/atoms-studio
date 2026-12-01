import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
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
import { Home, ProjectList } from './Home.tsx';
import { Workspace } from './Workspace.tsx';

const readRoute = () =>
  location.pathname.startsWith('/project/')
    ? location.pathname.split('/')[2] || 'home'
    : location.hash === '#projects'
      ? 'library'
      : 'home';
export default function App() {
  const [route, setRoute] = useState(readRoute),
    [projects, setProjects] = useState<Project[]>([]),
    [catalog, setCatalog] = useState<Catalog>({ defaultId: 'gpt-6.2-sol', available: [] });
  const [choice, setChoice] = useState<ModelChoice>('default'),
    [prompt, setPrompt] = useState(() => sessionStorage.getItem('draft:new') ?? ''),
    [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(''),
    [title, setTitle] = useState(''),
    [drawer, setDrawer] = useState(false),
    [focusTick, setFocusTick] = useState(0);
  const pending = useRef<{ signature: string; projectId: string; requestId: string } | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const refreshList = useCallback(() => {
    void api<{ projects: Project[] }>('/projects')
      .then((d) => {
        setProjects(d.projects);
        setWorkspaceReady(true);
      })
      .catch((e) => setNotice(errorText(e)));
  }, []);
  const loadCatalog = useCallback(() => {
    void api<Catalog>('/models')
      .then((d) => {
        setCatalog(d);
        if (!d.available.length) setNotice('当前没有可用的生成模型。已有项目仍可查看。');
      })
      .catch((e) => setNotice(errorText(e)));
  }, []);
  useEffect(() => {
    refreshList();
    loadCatalog();
    const back = () => {
      setRoute(readRoute());
      setDrawer(false);
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [refreshList, loadCatalog]);
  function go(r: string) {
    if (r !== route)
      history.pushState({}, '', r === 'home' ? '/' : r === 'library' ? '/#projects' : '/project/' + r);
    setRoute(r);
    setDrawer(false);
    setNotice('');
  }
  const changePrompt = (s: string) => {
    setPrompt(s);
    sessionStorage.setItem('draft:new', s);
  };
  async function create() {
    if (busy || !prompt.trim()) return;
    setBusy(true);
    setNotice('');
    try {
      const signature = JSON.stringify([prompt.trim(), choice]);
      if (pending.current?.signature !== signature) {
        const project = await api<Project>('/projects', 'POST', { title: prompt.trim().slice(0, 34) });
        pending.current = { signature, projectId: project.id, requestId: crypto.randomUUID() };
      }
      const { projectId, requestId } = pending.current;
      await api('/projects/' + projectId + '/runs', 'POST', {
        clientRequestId: requestId,
        baseVersionId: null,
        modelChoice: choice,
        prompt: prompt.trim(),
      });
      pending.current = null;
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
  const work = route !== 'home' && route !== 'library',
    heading =
      route === 'home'
        ? '工作台'
        : route === 'library'
          ? '项目库'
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
            <button
              className="icon-button menu-open"
              aria-label="打开侧栏"
              onClick={() => setDrawer(true)}
            >
              <Menu size={19} />
            </button>
            <Shapes size={16} />
            <span className="crumb-root">工作空间</span>
            <ChevronRight size={13} />
            <strong>{heading || '应用项目'}</strong>
          </div>
          <span className="service">
            <i className={catalog.available.length ? 'live-dot' : 'offline-dot'} />
            {catalog.available.length ? `${catalog.available.length} 个模型可用` : '模型未连接'}
          </span>
        </header>
        {notice && (
          <div className="notice global-notice" role="alert">
            <CircleAlert size={16} />
            <span>{notice}</span>
            <button
              onClick={() => {
                setNotice('');
                refreshList();
                loadCatalog();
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
            projects={projects}
            prompt={prompt}
            setPrompt={changePrompt}
            catalog={catalog}
            choice={choice}
            setChoice={setChoice}
            busy={busy || !workspaceReady}
            open={go}
            submit={() => void create()}
            focusTick={focusTick}
          />
        ) : route === 'library' ? (
          <div className="library-content">
            <ProjectList projects={projects} open={go} library />
          </div>
        ) : (
          <Workspace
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
