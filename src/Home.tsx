import type { OutputMode, Preferences, Upload } from '../shared/workbench.ts';
import { useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChartNoAxesCombined,
  FolderClosed,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  Utensils,
} from 'lucide-react';
import type { Catalog, ModelChoice, Project } from '../shared/types.ts';
import { Composer } from './Composer.tsx';
import { shortDate } from './api.ts';

export const examples = [
  {
    id: 'vote',
    title: '午餐现场计票',
    desc: '为选项投票，实时查看总数。',
    prompt:
      '帮我做一个午餐现场计票器。面馆、便当、咖喱各从 0 票开始，可以重复给任一选项加一票，显示每项票数和总票数。刷新后票数还在。',
    icon: Utensils,
  },
  {
    id: 'book',
    title: '个人阅读书架',
    desc: '记录书名，按阅读进度筛选。',
    prompt:
      '做一个个人阅读书架。可以录入书名和作者，切换「想读、在读、已读」，按阅读状态筛选，并保存自己的记录。',
    icon: BookOpen,
  },
  {
    id: 'budget',
    title: '旅行花费手账',
    desc: '按类别记账，追踪旅行预算。',
    prompt:
      '制作一个旅行花费手账，可设置预算、记录金额与类别、删除一笔花费，显示累计花费、剩余预算及按类别的汇总。刷新后保留记录。',
    icon: ChartNoAxesCombined,
  },
];
function Artwork() {
  return (
    <div className="hero-art" aria-hidden="true">
      <div className="art-grid" />
      <div className="art-ellipse" />
      <div className="art-stack">
        {[0, 1, 2].map((n) => (
          <div key={n} className={'art-tile layer-' + n}>
            <span />
            <i />
            <b />
          </div>
        ))}
      </div>
      <i className="art-spark spark-a" />
      <i className="art-spark spark-b" />
    </div>
  );
}
function Thumbnail({ id }: { id: string }) {
  if (id === 'vote')
    return (
      <div className="thumb thumb-vote" aria-hidden="true">
        <div className="mini poll-mini">
          <div className="mini-heading">
            <span className="mini-dot" />
            午餐投票 <i>LIVE</i>
          </div>
          <div className="mini-bar">
            <b />
            <span>面馆</span>
            <em>8</em>
          </div>
          <div className="mini-bar second">
            <b />
            <span>便当</span>
            <em>5</em>
          </div>
          <div className="mini-bar third">
            <b />
            <span>咖喱</span>
            <em>3</em>
          </div>
        </div>
      </div>
    );
  if (id === 'book')
    return (
      <div className="thumb thumb-book" aria-hidden="true">
        <div className="mini shelf-mini">
          <div className="mini-heading">
            <BookOpen size={12} /> 阅读书架
          </div>
          <div className="mini-books">
            <i>
              山<br />海
            </i>
            <i>
              Read
              <br />
              more.
            </i>
            <i>
              漫<br />游
            </i>
          </div>
          <div className="shelf-rule" />
        </div>
      </div>
    );
  return (
    <div className="thumb thumb-budget" aria-hidden="true">
      <div className="mini budget-mini">
        <div className="mini-heading">
          旅行预算 <span>↗</span>
        </div>
        <strong>¥ 2,480</strong>
        <div className="mini-chart">
          {[27, 46, 37, 70, 54, 83, 62, 95, 79].map((h, i) => (
            <i key={i} style={{ height: h + '%' }} />
          ))}
        </div>
      </div>
    </div>
  );
}
export function ProjectList({
  projects,
  open,
  library = false,
}: {
  projects: Project[];
  open: (id: string) => void;
  library?: boolean;
}) {
  const [search, setSearch] = useState('');
  const visible = projects.filter((p) => p.title.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <section className="project-section">
      <div className="section-head">
        <h2>{library ? '项目库' : '最近项目'}</h2>
        {library && <span className="count">{projects.length}</span>}
      </div>
      {library && (
        <label className="search-field">
          <Search size={16} />
          <input placeholder="搜索项目名称" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}
      {visible.length ? (
        <div className="project-list">
          {(library ? visible : visible.slice(0, 4)).map((p) => (
            <button key={p.id} onClick={() => open(p.id)}>
              <span className="project-icon">
                <LayoutGrid size={18} />
              </span>
              <strong>{p.title}</strong>
              <small>{p.currentId ? '已保存版本' : '草稿'}</small>
              <time>{shortDate(p.updatedAt)}</time>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-row">
          <FolderClosed size={21} />
          <span>{search ? '没有匹配的项目' : '生成的应用会保存在这里'}</span>
        </div>
      )}
    </section>
  );
}
type HomeProps = {
  outputMode: OutputMode;
  setOutputMode: (mode: OutputMode) => void;
  projects: Project[];
  prefs: Preferences;
  files: Upload[];
  setFiles: (v: Upload[]) => void;
  catalog: Catalog;
  choice: ModelChoice;
  setChoice: (m: ModelChoice) => void;
  prompt: string;
  setPrompt: (p: string) => void;
  busy: boolean;
  open: (id: string) => void;
  submit: () => void;
  focusTick: number;
};
export function Home({
  projects,
  prefs,
  files,
  setFiles,
  catalog,
  choice,
  setChoice,
  outputMode,
  setOutputMode,
  prompt,
  setPrompt,
  busy,
  open,
  submit,
  focusTick,
}: HomeProps) {
  const [pick, setPick] = useState<string | null>(null),
    [focus, setFocus] = useState(0);
  return (
    <div className="home-content">
      <section className="create-board">
        <Artwork />
        <div className="hero-copy">
          <h1>你想构建什么？</h1>
          <p>提问、查资料，或用一句话生成可以直接使用的网页应用。</p>
        </div>
        <Composer
          value={prompt}
          onChange={(v) => {
            setPrompt(v);
            setPick(null);
          }}
          choice={choice}
          onChoice={setChoice}
          outputMode={outputMode}
          onMode={setOutputMode}
          catalog={catalog}
          disabled={busy}
          onSubmit={submit}
          focusTick={focus + focusTick}
          files={files}
          setFiles={setFiles}
          documents={prefs.installed.includes('documents')}
          meter={{
            used: 0,
            max: prefs.models[choice === 'default' ? prefs.defaultModel : choice].context,
            estimated: true,
            lastInput: null,
            lastOutput: null,
            cached: 0,
          }}
        />
      </section>
      <section className="examples">
        <div className="section-head">
          <h2>从示例开始</h2>
          <span className="section-note">
            <SlidersHorizontal size={14} />
            可编辑需求
          </span>
        </div>
        <div className="example-grid">
          {examples.map((example) => (
            <button
              className={'example-card ' + (pick === example.id ? 'picked' : '')}
              key={example.id}
              onClick={() => {
                setPrompt(example.prompt);
                setPick(example.id);
                setFocus((f) => f + 1);
              }}
            >
              <Thumbnail id={example.id} />
              <div className="example-caption">
                <div>
                  <strong>{example.title}</strong>
                  <p>{example.desc}</p>
                </div>
                {pick === example.id ? <Check size={18} /> : <ArrowRight size={18} />}
              </div>
            </button>
          ))}
        </div>
      </section>
      <ProjectList projects={projects} open={open} />
    </div>
  );
}
