import { useEffect, useId, useState } from 'react';
import { useResolvedAppearance } from './AppearancePicker.tsx';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Run } from '../shared/types.ts';

function Diagram({ code }: { code: string }) {
  const appearance = useResolvedAppearance();
  const id = useId().replace(/[^a-zA-Z0-9]/g, ''),
    [url, setUrl] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true,
      blob = '';
    setUrl('');
    setError('');
    (async () => {
      if (
        code.length > 12000 ||
        /%%\s*\{|^\s*---|^\s*(?:click|linkStyle .*url)\s|<\s*\/?[a-z]|javascript\s*:|https?:\/\//im.test(
          code,
        )
      )
        throw new Error('图表含不支持的外部链接、配置或标记。');
      const { default: mermaid } = await import('mermaid');
      if (!active) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        maxEdges: 180,
        maxTextSize: 12000,
        suppressErrorRendering: true,
        htmlLabels: false,
        theme: appearance === 'dark' ? 'dark' : 'neutral',
      });
      const { svg } = await mermaid.render('atomsdiagram' + id, code);
      if (!active) return;
      blob = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      setUrl(blob);
    })().catch((e) => {
      if (active) setError(e instanceof Error ? e.message.slice(0, 180) : '图表格式无效。');
    });
    return () => {
      active = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [code, id, appearance]);
  return (
    <figure className="diagram">
      {url ? <img src={url} alt="Mermaid 图表" /> : <small>{error || '正在绘制图表…'}</small>}
      <details>
        <summary>图表源码</summary>
        <pre>{code}</pre>
      </details>
    </figure>
  );
}
export function Answer({
  text,
  diagrams,
  streaming = false,
}: {
  text: string;
  diagrams: boolean;
  streaming?: boolean;
}) {
  return (
    <div className={'answer-markdown' + (streaming ? ' is-streaming' : '')}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          img: ({ alt }) => <span>{alt ?? '图片'}</span>,
          pre: ({ children, node }) => {
            const c = node?.children[0];
            if (
              diagrams &&
              !streaming &&
              c?.type === 'element' &&
              c.tagName === 'code' &&
              String(c.properties.className ?? '').includes('language-mermaid')
            ) {
              const code = c.children
                .filter((x) => x.type === 'text')
                .map((x) => x.value)
                .join('');
              return <Diagram code={code} />;
            }
            return <pre>{children}</pre>;
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
export function Sources({ sources }: { sources: Run['sources'] }) {
  return sources.length ? (
    <div className="answer-sources">
      <b>检索来源</b>
      {sources.map((s, i) => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">
          {i + 1}. {s.title}
        </a>
      ))}
    </div>
  ) : null;
}
