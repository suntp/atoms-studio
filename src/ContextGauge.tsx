import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  emptyDraft,
  imageTokenEstimate,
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

const phases: Record<string, string> = {
  queued: '排队',
  route: '交付判断',
  research: '联网取证',
  report: '撰写报告',
  build: '构建网页',
  continue: '模型处理',
  generate: '生成',
  repair: '修订',
  retry: '重试',
  compact: '压缩',
};
const number = (n: number) => n.toLocaleString('zh-CN');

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
  const used = meter?.next ? prediction?.used : meter?.used;
  const percent = used === undefined ? null : windowPercent(used, limit);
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
          style={{ background: 'conic-gradient(var(--accent-fill) ' + (percent?.pct ?? 0) + '%,var(--line) 0)' }}
        />
        {used === undefined ? '…' : (draft.state === 'ready' ? '' : '≈') + tokenLabel(used)} /{' '}
        {tokenLabel(limit)}
      </button>
      {tip &&
        createPortal(
          <span ref={popup} id={tooltipId} style={position} className="ctx-tip" role="tooltip">
            <b>会话上下文窗口</b>
            {percent && (
              <span>
                {percent.used} 已用（剩余 {percent.remaining}）<br />
              </span>
            )}
            {used === undefined ? (
              '正在获取上下文…'
            ) : (
              <span>
                {meter?.next
                  ? {
                      ready: '下次请求输入估算',
                      updating: '上次草稿估算 · 正在更新',
                      starting: '基础上下文 · 草稿计算中',
                      error: '基础上下文 · 草稿估算暂不可用',
                    }[draft.state]
                  : meter?.estimated
                    ? '当前请求输入估算'
                    : '当前调用实际输入及输出'}{' '}
                {number(used)} / {number(limit)} tokens
              </span>
            )}
            {prediction && (
              <span className="ctx-breakdown">
                <span>
                  系统及交付判断指令 <em>{number(prediction.setup.system)}</em>
                </span>
                <span>
                  工具定义 · {prediction.setup.toolNames.join('、')}{' '}
                  <em>{number(prediction.setup.tools)}</em>
                </span>
                <span>
                  已启用插件清单（{prediction.setup.pluginCount} 项）{' '}
                  <em>{number(prediction.setup.plugins)}</em>
                </span>
                {!!prediction.setup.skillCount && (
                  <span>
                    已启用技能（{prediction.setup.skillCount} 项）
                    <em>{number(prediction.setup.skillTokens ?? 0)}</em>
                  </span>
                )}
                <span>
                  项目及保留对话（{prediction.turns} 轮） <em>{number(prediction.retained)}</em>
                </span>
                <span>
                  草稿与附件 <em>{number(prediction.draftTokens)}</em>
                </span>
                <span>
                  消息封装及运行标记 <em>{number(prediction.setup.framing)}</em>
                </span>
              </span>
            )}
            {prediction && (
              <small>
                首步使用交付判断工具。
                {prediction.setup.skillCount ? '已计入启用技能的正文。' : '当前未启用自选技能。'}
                {draft.cost.images ? '图片按每张约 ' + number(imageTokenEstimate) + ' tokens 估算。' : ''}
              </small>
            )}
            {meter?.stage && <small>当前阶段 · {phases[meter.stage] ?? '模型处理'}</small>}
            {meter && (
              <small>
                {meter.lastInput === null
                  ? '暂无供应商用量回报'
                  : '上次实报输入 ' +
                    number(meter.lastInput) +
                    '（含缓存读取 ' +
                    number(meter.cached) +
                    '），输出 ' +
                    number(meter.lastOutput ?? 0)}
              </small>
            )}
          </span>,
          document.body,
        )}
    </span>
  );
}
