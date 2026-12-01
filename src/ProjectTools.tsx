import { useEffect, useState } from 'react';
import { FileText, Terminal, X } from 'lucide-react';
import { api, errorText } from './api.ts';
import type { FileItem, PluginId } from '../shared/workbench.ts';
export function ProjectTools({
  id,
  installed,
  close,
}: {
  id: string;
  installed: PluginId[];
  close: () => void;
}) {
  const [items, setItems] = useState<FileItem[]>([]),
    [name, setName] = useState(''),
    [text, setText] = useState(''),
    [command, setCommand] = useState('ls'),
    [out, setOut] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const base = '/projects/' + id;
  async function list() {
    if (installed.includes('files')) setItems(await api(base + '/files'));
  }
  useEffect(() => {
    void list().catch((e) => setMessage(errorText(e)));
  }, [id]);
  async function run(fn: () => Promise<void>) {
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
  return (
    <div
      className="dialog-shade"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
      }}
    >
      <section className="tool-dialog" role="dialog" aria-modal="true" aria-label="项目工具">
        <header>
          <h2>项目工具</h2>
          <button className="icon-button" autoFocus aria-label="关闭工具" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {installed.includes('files') && (
          <>
            <h3>
              <FileText size={16} />
              工作区文件
            </h3>
            <div className="file-list">
              {items.map((f) => (
                <button
                  disabled={busy}
                  key={f.path}
                  onClick={() =>
                    void run(async () => {
                      const data = await api<{ text: string }>(
                        base + '/file?path=' + encodeURIComponent(f.path),
                      );
                      setName(f.path);
                      setText(data.text);
                    })
                  }
                >
                  {f.path} <small>{f.size} B</small>
                </button>
              ))}
            </div>
            <label>
              相对路径
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="notes/ideas.md"
              />
            </label>
            <label>
              文件内容
              <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <button
              className="secondary-action"
              disabled={busy || !name.trim()}
              onClick={() =>
                void run(async () => {
                  await api(base + '/file', 'PUT', { path: name, text });
                  await list();
                  setMessage('文件已保存。');
                })
              }
            >
              保存文件
            </button>
          </>
        )}
        {installed.includes('terminal') && (
          <>
            <h3>
              <Terminal size={16} />
              项目终端
            </h3>
            <small>工作目录 /workspace。输入 help 查看可用命令。</small>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const value = await api<{ output: string }>(base + '/terminal', 'POST', { command });
                  setOut(value.output || '（无输出）');
                  await list();
                });
              }}
            >
              <div className="command-input">
                <input
                  aria-label="终端命令"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                />
                <button className="primary-action" disabled={busy || !command.trim()}>
                  运行
                </button>
              </div>
            </form>
            {out && <pre className="terminal-output">{out}</pre>}
          </>
        )}
        {message && (
          <p className="inline-feedback" role="status">
            {message}
          </p>
        )}
      </section>
    </div>
  );
}
