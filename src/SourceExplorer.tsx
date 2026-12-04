import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileCode2,
  Folder,
  Search,
} from 'lucide-react';
import { highlightLines } from './source-highlighting.ts';
import type { SourceFile } from '../shared/types.ts';
type Tree = { folders: Map<string, Tree>; files: SourceFile[] };
function directory(): Tree {
  return { folders: new Map(), files: [] };
}
function tree(files: SourceFile[]) {
  const root = directory();
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    let here = root;
    for (const part of file.path.split('/').slice(0, -1)) {
      if (!here.folders.has(part)) here.folders.set(part, directory());
      here = here.folders.get(part)!;
    }
    here.files.push(file);
  }
  return root;
}
function Branch({
  node,
  prefix,
  collapsed,
  toggle,
  select,
  active,
}: {
  node: Tree;
  prefix: string;
  collapsed: Set<string>;
  toggle: (s: string) => void;
  select: (s: string) => void;
  active: string;
}) {
  return (
    <ul>
      {[...node.folders].map(([name, child]) => {
        const path = prefix + name + '/';
        return (
          <li key={path}>
            <button aria-expanded={!collapsed.has(path)} onClick={() => toggle(path)}>
              {collapsed.has(path) ? <ChevronRight /> : <ChevronDown />}
              <Folder />
              {name}
            </button>
            {!collapsed.has(path) && (
              <Branch {...{ node: child, prefix: path, collapsed, toggle, select, active }} />
            )}
          </li>
        );
      })}
      {node.files.map((f) => (
        <li key={f.path}>
          <button
            className={f.path === active ? 'selected' : ''}
            aria-pressed={f.path === active}
            title={f.path}
            onClick={() => select(f.path)}
          >
            <FileCode2 />
            {f.path.split('/').at(-1)}
          </button>
        </li>
      ))}
    </ul>
  );
}
export function SourceExplorer({ files, title }: { files: SourceFile[]; title: string }) {
  const [path, setPath] = useState(''),
    [query, setQuery] = useState(''),
    [closed, setClosed] = useState(new Set(['src/atoms/'])),
    [notice, setNotice] = useState('');
  const file =
    files.find((f) => f.path === path) ?? files.find((f) => f.path === 'src/App.tsx') ??
    files.find((f) => f.path === 'src/main.ts') ?? files[0],
    node = useMemo(
      () => tree(files.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()))),
      [files, query],
    );
  const lines = useMemo(() => (file ? highlightLines(file.path, file.content) : []), [file]);
  async function download() {
    try {
      const { zipSync, strToU8 } = await import('fflate'),
        archive = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.content)])));
      const url = URL.createObjectURL(new Blob([new Uint8Array(archive)], { type: 'application/zip' })),
        a = document.createElement('a');
      a.href = url;
      a.download = title.replace(/[\\/:*?"<>|]/g, '-') + '.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setNotice('源码下载失败，请重试。');
    }
  }
  if (!file) return <p>版本保存后可查看源码。</p>;
  return (
    <section className="source-explorer">
      <nav aria-label="项目目录">
        <label>
          <Search size={15} />
          <input
            aria-label="搜索文件"
            placeholder="搜索文件"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Branch
          node={node}
          prefix=""
          collapsed={query ? new Set() : closed}
          active={file.path}
          select={(p) => {
            setPath(p);
            setNotice('');
          }}
          toggle={(p) =>
            setClosed((s) => {
              const n = new Set(s);
              if (n.has(p)) n.delete(p);
              else n.add(p);
              return n;
            })
          }
        />
      </nav>
      <section className="source-reader">
        <header>
          <b title={file.path}>
            <Code2 size={15} />
            {file.path}
          </b>
          <button
            aria-label="复制当前文件"
            onClick={() =>
              void navigator.clipboard
                .writeText(file.content)
                .then(() => setNotice('已复制'))
                .catch(() => setNotice('无法访问剪贴板。'))
            }
          >
            {notice === '已复制' ? <Check /> : <Copy />}
          </button>
          <button aria-label="下载项目源码 ZIP" onClick={() => void download()}>
            <Download />
          </button>
        </header>
        {notice && <small role="status">{notice}</small>}
        <div className="source-lines" aria-label="当前文件内容" tabIndex={0}>
          {lines.map((line, i) => (
            <div key={i}>
              <i aria-hidden="true">{i + 1}</i>
              <code>
                {line.length
                  ? line.map((p, i) => (
                      <span key={i} className={p.type ? 'syntax-' + p.type : undefined}>
                        {p.text}
                      </span>
                    ))
                  : ' '}
              </code>
            </div>
          ))}
        </div>
      </section>
    </section>
  );
}
