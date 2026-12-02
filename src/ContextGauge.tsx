import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  emptyDraft,
  type ContextParts,
  projectContext,
  windowPercent,
  type DraftCost,
} from '../shared/context.ts';
import type { ModelId } from '../shared/types.ts';
import { tokenLabel, type ContextMeter, type Upload } from '../shared/workbench.ts';

function useDraftCost(value: string, files: Upload[], enabled: boolean) {
  const worker = useRef<Worker | null>(null),
    sequence = useRef(0);
  const [result, setResult] = useState<{ value: string; files: Upload[]; cost: DraftCost | null }>();
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );
  const empty = !value.trim() && !files.length;
  useEffect(() => {
    if (empty) {
      setResult(undefined);
      return;
    }
    if (!enabled) return;
    const id = ++sequence.current;
    let active = true;
    const done = (cost: DraftCost | null) => {
      if (active) setResult({ value, files, cost });
    };
    const timer = window.setTimeout(() => {
      try {
        worker.current ??= new Worker(new URL('./draft-tokens.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.current.onmessage = ({ data }) => {
          if (data.id === id) done({ text: data.tokens, images: files.filter((f) => f.image).length });
        };
        worker.current.onerror = () => {
          worker.current?.terminate();
          worker.current = null;
          done(null);
        };
        worker.current.postMessage({
          id,
          request: value,
          attachments: files.map((f) => ({ name: f.name, text: f.text })),
        });
      } catch {
        done(null);
      }
    }, 100);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [enabled, empty, value, files]);
  if (!enabled || empty) return { cost: emptyDraft, state: 'ready' } as const;
  if (result?.value === value && result.files === files)
    return result.cost
      ? ({ cost: result.cost, state: 'ready' } as const)
      : ({ cost: emptyDraft, state: 'error' } as const);
  const previous = result?.files === files ? result.cost : null;
  return { cost: previous ?? emptyDraft, state: previous ? 'updating' : 'starting' } as const;
}

const categories: { key: keyof ContextParts; label: string; color: string }[] = [
  { key: 'tools', label: '系统工具', color: '#479cff' },
  { key: 'mcp', label: 'MCP 工具', color: '#4286d6' },
  { key: 'skills', label: '技能', color: '#3878bb' },
  { key: 'system', label: '系统提示词', color: '#34649a' },
  { key: 'other', label: '其他', color: '#455e7a' },
  { key: 'messages', label: '消息', color: '#36526f' },
];
const compactCount = (n: number) =>
  n >= 10000 ? Number((n / 10000).toFixed(2)) + '万' : n.toLocaleString('zh-CN');
export function ContextGauge({
  meter,
  max,
  model,
  value,
  files,
}: {
  meter?: ContextMeter;
  max: number;
  model: ModelId;
  value: string;
  files: Upload[];
}) {
  const [tip, setTip] = useState(false);
  const button = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLSpanElement>(null);
  const tooltipId = useId();
  const [position, setPosition] = useState({ top: 0, left: 0 });
  useLayoutEffect(() => {
    if (!tip || !button.current || !popup.current) return;
    const place = () => {
      if (!button.current || !popup.current) return;
      const anchor = button.current.getBoundingClientRect(),
        box = popup.current.getBoundingClientRect();
      const top = anchor.top - box.height - 8;
      setPosition({
        left: Math.max(8, Math.min(innerWidth - box.width - 8, anchor.right - box.width)),
        top: Math.max(8, top >= 8 ? top : Math.min(innerHeight - box.height - 8, anchor.bottom + 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popup.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [tip]);
  const draft = useDraftCost(value, files, !!meter?.next);
  const limit = meter?.stage ? meter.max : max;
  const prediction = meter?.next ? projectContext(meter.next, model, limit, draft.cost) : null;
  const used = meter?.awaitingMeasurement ? undefined : meter?.next ? prediction?.used : meter?.used;
  const percent = used === undefined ? null : windowPercent(used, limit);
  const parts = prediction?.parts ?? meter?.parts;
  const total = parts ? Object.values(parts).reduce((a, b) => a + b, 0) : 0;
  const scope = meter?.stage
    ? meter.estimated
      ? '当前请求输入估算'
      : '当前请求实报输入及输出'
    : '下次请求输入估算';
  return (
    <span className="ctx-wrap">
      <button
        ref={button}
        aria-describedby={tip ? tooltipId : undefined}
        type="button"
        className="ctx-button"
        aria-label="会话上下文"
        aria-expanded={tip}
        aria-busy={draft.state === 'updating' || draft.state === 'starting'}
        onClick={() => setTip(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setTip(false);
        }}
        onMouseEnter={() => setTip(true)}
        onMouseLeave={(e) => {
          if (document.activeElement !== e.currentTarget) setTip(false);
        }}
        onFocus={() => setTip(true)}
        onBlur={() => setTip(false)}
      >
        <span
          className="ctx-ring"
          style={{
            background: 'conic-gradient(var(--accent-fill) ' + (percent?.pct ?? 0) + '%,var(--line) 0)',
          }}
        />
        {used === undefined ? '…' : (draft.state === 'ready' ? '' : '≈') + tokenLabel(used)} /{' '}
        {tokenLabel(limit)}
      </button>
      {tip &&
        createPortal(
          <span ref={popup} id={tooltipId} style={position} className="ctx-tip" role="tooltip">
            <span className="ctx-heading">
              <b>上下文容量</b>
              <span title={scope + '，单位为 tokens'}>
                {used === undefined
                  ? '…'
                  : (meter?.next || meter?.estimated ? '≈ ' : '') + compactCount(used)}{' '}
                / {compactCount(limit)}
                {percent ? '（' + percent.used + '）' : ''}
              </span>
            </span>
            <span className="ctx-track" aria-hidden="true">
              {categories.map((c) => (
                <i
                  key={c.key}
                  style={{
                    background: c.color,
                    width: (total && percent ? (percent.pct * (parts?.[c.key] ?? 0)) / total : 0) + '%',
                  }}
                />
              ))}
              {!total && percent && <i style={{ background: '#455e7a', width: percent.pct + '%' }} />}
            </span>
            <span className="ctx-legend" aria-label="按已用上下文的估算占比">
              {categories.map((c) => (
                <span
                  key={c.key}
                  title={
                    (c.key === 'skills' ? '插件和技能目录，以及本轮已读取的正文 · ' : '') +
                    (parts?.[c.key] ?? 0).toLocaleString() +
                    ' 个估算 tokens'
                  }
                >
                  <i style={{ background: c.color }} />
                  {c.label}
                  <em>{total && parts ? windowPercent(parts[c.key], total).used : '—'}</em>
                </span>
              ))}
            </span>
            <span className="ctx-cache" title="本会话累计缓存读取 tokens ÷ 供应商实报输入 tokens">
              平均缓存命中率<em>{meter?.cacheRate == null ? '—' : windowPercent(meter.cacheRate, 1).used}</em>
            </span>
          </span>,
          document.body,
        )}
    </span>
  );
}
