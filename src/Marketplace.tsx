import { useEffect, useState } from 'react';
import {
  Activity,
  BookOpenText,
  Boxes,
  Check,
  Code2,
  ExternalLink,
  FileStack,
  Folder,
  Globe,
  Layers,
  Palette,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Unplug,
  X,
} from 'lucide-react';
import { plugins, type Preferences } from '../shared/workbench.ts';
import { officialMarket, type Shelf, type MarketEntry, type SkillDoc } from '../shared/market.ts';
import { api, errorText } from './api.ts';
const icons = {
  files: Folder,
  terminal: Terminal,
  inspection: Activity,
  clarify: Sparkles,
  search: Globe,
  documents: FileStack,
  diagrams: Layers,
  deepReports: BookOpenText,
  statistics: Activity,
};
type Pane = 'browse' | 'installed' | 'sources';
export function Marketplace({
  prefs,
  save,
  changed,
}: {
  prefs: Preferences;
  save: (p: Preferences) => Promise<void>;
  changed: () => void;
}) {
  const [shelf, setShelf] = useState<Shelf>({ sources: [officialMarket], skills: [] }),
    [repo, setRepo] = useState(officialMarket),
    [entries, setEntries] = useState<MarketEntry[]>([]),
    [pane, setPane] = useState<Pane>('browse'),
    [query, setQuery] = useState(''),
    [limit, setLimit] = useState(12),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [message, setMessage] = useState(''),
    [network, setNetwork] = useState(''),
    [epoch, setEpoch] = useState(0),
    [entryRepo, setEntryRepo] = useState(''),
    [editor, setEditor] = useState<SkillDoc | null>(null),
    [reader, setReader] = useState<{ entry: MarketEntry; repo: string; docs: SkillDoc[] } | null>(null);
  const accept = (s: Shelf) => {
    setShelf(s);
    setRepo((r) => (s.sources.includes(r) ? r : s.sources[0] || ''));
  };
  useEffect(() => {
    let live = true;
    api<Shelf>('/market')
      .then((s) => {
        if (live) accept(s);
      })
      .catch((e) => {
        if (live) setMessage(errorText(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    setEntries([]);
    setNetwork('');
    if (!repo) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api<MarketEntry[]>('/market/catalog?repo=' + encodeURIComponent(repo))
      .then((list) => {
        if (live) setEntries(list);
      })
      .catch((e) => {
        if (live) setNetwork(errorText(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [repo, epoch]);
  useEffect(() => {
    if (!editor && !reader) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditor(null);
        setReader(null);
      }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [!!editor, !!reader]);
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await fn();
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function mutate(path: string, body: unknown) {
    accept(await api<Shelf>('/market/' + path, 'PUT', body));
    changed();
  }
  const search = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const shown = entries.filter((p) =>
    search(p.name + ' ' + p.category + ' ' + p.description + ' ' + p.publisher),
  );
  const add = () => {
    setMessage('');
    setReader(null);
    setEditor({ id: crypto.randomUUID(), name: '', description: '', instructions: '' });
  };
  return (
    <div className="marketplace">
      <section className="market-hero">
        <div>
          <small>Atoms Studio</small>
          <h2>扩展库</h2>
          <p>
            {plugins.length} 个工作台工具 · {shelf.sources.length} 个已连接市场
          </p>
        </div>
        <div className="market-emblem" aria-hidden="true">
          <Boxes size={58} strokeWidth={1.1} />
        </div>
      </section>
      <nav className="market-nav" aria-label="插件市场分类">
        {(
          [
            ['browse', '发现'],
            ['installed', '已安装'],
            ['sources', '市场来源'],
          ] as const
        ).map(([k, v]) => (
          <button
            key={k}
            aria-pressed={pane === k}
            onClick={() => {
              setPane(k);
              setMessage('');
            }}
          >
            {v}
            {k === 'installed' ? ' ' + (prefs.installed.length + shelf.skills.length) : ''}
          </button>
        ))}
        <button className="new-plugin" onClick={add}>
          <Plus size={14} />
          自定义插件
        </button>
      </nav>
      {message && (
        <p className="inline-feedback" role="status">
          {message}
        </p>
      )}
      {pane === 'sources' ? (
        <>
          <h2>已连接的市场</h2>
          {shelf.sources.map((r) => (
            <div key={r} className="market-source">
              <Globe />
              <span>
                <b>{r}</b>
                <small>{r === officialMarket ? 'Anthropic 官方市场' : 'GitHub 插件市场'}</small>
              </span>
              <button
                disabled={busy}
                onClick={() => void act(() => mutate('sources', { repo: r, enabled: false }))}
              >
                <Unplug size={14} />
                断开
              </button>
            </div>
          ))}
          <form
            className="connect-market"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await mutate('sources', { repo: entryRepo, enabled: true });
                setEntryRepo('');
              });
            }}
          >
            <label>
              连接 GitHub 市场（Claude / Grok）
              <input
                required
                placeholder="例如 xai-org/plugin-marketplace"
                value={entryRepo}
                onChange={(e) => setEntryRepo(e.target.value)}
              />
            </label>
            <button className="primary-action" disabled={busy}>
              连接市场
            </button>
          </form>
        </>
      ) : (
        <>
          <label className="market-search">
            <Search size={16} />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(12);
              }}
              placeholder="搜索名称、功能或作者"
              aria-label="搜索插件"
            />
          </label>
          <h2>工作台工具</h2>
          <div className="extension-grid">
            {plugins
              .filter(
                (p) =>
                  search(p.name + p.description + p.group) &&
                  (pane === 'browse' || prefs.installed.includes(p.id)),
              )
              .map((p) => {
                const installed = prefs.installed.includes(p.id),
                  Icon = icons[p.id];
                return (
                  <article key={p.id}>
                    <header>
                      <i>
                        <Icon />
                      </i>
                      <small>{p.group}</small>
                    </header>
                    <h3>{p.name}</h3>
                    <p>{p.description}</p>
                    <footer>
                      <small>Atoms Studio</small>
                      <button
                        disabled={busy}
                        aria-label={(installed ? '移除' : '安装') + p.name}
                        onClick={() =>
                          void act(() =>
                            save({
                              ...prefs,
                              installed: installed
                                ? prefs.installed.filter((v) => v !== p.id)
                                : [...prefs.installed, p.id],
                            }),
                          )
                        }
                      >
                        {installed ? <Check size={13} /> : <Plus size={13} />}{' '}
                        {installed ? '已安装 · 移除' : '安装'}
                      </button>
                    </footer>
                  </article>
                );
              })}
          </div>
          {pane === 'installed' ? (
            <>
              <h2>我的技能插件</h2>
              <div className="extension-grid">
                {shelf.skills
                  .filter((s) => search(s.name + s.description))
                  .map((s) => (
                    <article key={s.id}>
                      <header>
                        <i>
                          <Code2 />
                        </i>
                        <small>{s.enabled ? '已启用' : '已停用'}</small>
                      </header>
                      <h3>{s.name}</h3>
                      <p>{s.description}</p>
                      <small>{s.source === 'custom' ? '自定义技能' : s.source}</small>
                      <footer>
                        {s.source === 'custom' && (
                          <button onClick={() => setEditor(s)}>
                            <Pencil size={13} />
                            编辑
                          </button>
                        )}
                        <button
                          disabled={busy}
                          onClick={() =>
                            void act(() =>
                              mutate('skills/' + s.id, { action: s.enabled ? 'disable' : 'enable' }),
                            )
                          }
                        >
                          {s.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => void act(() => mutate('skills/' + s.id, { action: 'remove' }))}
                        >
                          移除
                        </button>
                      </footer>
                    </article>
                  ))}
              </div>
              {!shelf.skills.length && <p>尚未添加自定义或社区技能。</p>}
            </>
          ) : (
            <>
              <div className="market-subhead">
                <h2>社区插件</h2>
                <select
                  aria-label="选择插件市场"
                  value={repo}
                  onChange={(e) => {
                    setRepo(e.target.value);
                    setLimit(12);
                  }}
                >
                  {shelf.sources.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </div>
              {network && (
                <p role="status">
                  {network} <button onClick={() => setEpoch((v) => v + 1)}>重试</button>
                </p>
              )}
              {loading && <p>正在同步 GitHub 目录…</p>}
              {!loading && !network && (
                <p>{repo ? shown.length + ' 个匹配条目' : '在市场来源中连接一个目录。'}</p>
              )}
              <div className="extension-grid">
                {shown.slice(0, limit).map((p) => (
                  <article key={p.name}>
                    <header>
                      <i className="community-icon">{p.category === 'design' ? <Palette /> : <Layers />}</i>
                      <small>{p.category}</small>
                    </header>
                    <h3>{p.name}</h3>
                    <p>{p.description}</p>
                    <footer>
                      <small>{p.publisher}</small>
                      <button
                        disabled={busy}
                        aria-label={'查看技能 ' + p.name}
                        onClick={() =>
                          void act(async () => {
                            const docs = await api<SkillDoc[]>(
                              '/market/documents?repo=' +
                                encodeURIComponent(repo) +
                                '&plugin=' +
                                encodeURIComponent(p.name),
                            );
                            setReader({ entry: p, docs, repo });
                          })
                        }
                      >
                        查看技能 <ExternalLink size={12} />
                      </button>
                    </footer>
                  </article>
                ))}
              </div>
              {shown.length > limit && (
                <button className="more-market" onClick={() => setLimit((v) => v + 24)}>
                  显示更多
                </button>
              )}
            </>
          )}
        </>
      )}
      {(editor || reader) && (
        <div className="market-backdrop">
          <section role="dialog" aria-modal="true" aria-label={editor ? '编辑自定义插件' : '查看社区技能'}>
            <header>
              <h2>{editor ? '自定义插件' : reader?.entry.name}</h2>
              <button
                aria-label="关闭插件详情"
                onClick={() => {
                  setEditor(null);
                  setReader(null);
                }}
              >
                <X />
              </button>
            </header>
            {message && <p role="alert">{message}</p>}
            {editor ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(async () => {
                    await mutate('custom', editor);
                    setEditor(null);
                    setPane('installed');
                  });
                }}
              >
                <label>
                  插件名称
                  <input
                    autoFocus
                    required
                    maxLength={100}
                    value={editor.name}
                    onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                  />
                </label>
                <label>
                  功能说明
                  <input
                    maxLength={1024}
                    value={editor.description}
                    onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                  />
                </label>
                <label>
                  技能指令
                  <textarea
                    required
                    maxLength={35000}
                    rows={8}
                    value={editor.instructions}
                    onChange={(e) => setEditor({ ...editor, instructions: e.target.value })}
                  />
                </label>
                <button className="primary-action" disabled={busy}>
                  保存插件
                </button>
              </form>
            ) : (
              reader?.docs.map((doc) => (
                <section className="skill-document" key={doc.id}>
                  <h3>{doc.name}</h3>
                  <details>
                    <summary>查看将加载的技能指令</summary>
                    <pre>{doc.instructions}</pre>
                  </details>
                  <button
                    disabled={busy || shelf.skills.some((s) => s.id === doc.id)}
                    onClick={() =>
                      void act(async () => {
                        await mutate('install', {
                          repo: reader.repo,
                          plugin: reader.entry.name,
                          id: doc.id,
                        });
                        setMessage('技能已安装，下次任务生效。');
                      })
                    }
                  >
                    {shelf.skills.some((s) => s.id === doc.id) ? '已安装' : '安装技能'}
                  </button>
                </section>
              ))
            )}
          </section>
        </div>
      )}
    </div>
  );
}
