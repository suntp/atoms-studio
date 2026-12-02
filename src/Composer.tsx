import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Check, ChevronDown, Cpu, LoaderCircle, Paperclip, X } from 'lucide-react';
import { MODEL_NAMES, type Catalog, type ModelChoice } from '../shared/types.ts';
import {
  defaultWindow,
  tokenLabel,
  type ContextMeter,
  type OutputMode,
  type Upload,
} from '../shared/workbench.ts';
import { errorText } from './api.ts';

type Props = {
  value: string;
  onChange: (s: string) => void;
  choice: ModelChoice;
  onChoice: (v: ModelChoice) => void;
  outputMode: OutputMode;
  onMode: (v: OutputMode) => void;
  catalog: Catalog;
  disabled: boolean;
  compact?: boolean;
  onSubmit: () => void;
  focusTick?: number;
  meter?: ContextMeter;
  files: Upload[];
  setFiles: (f: Upload[]) => void;
  documents: boolean;
};
export function Composer({
  value,
  onChange,
  choice,
  onChoice,
  outputMode,
  onMode,
  catalog,
  disabled,
  compact = false,
  onSubmit,
  focusTick = 0,
  meter,
  files,
  setFiles,
  documents,
}: Props) {
  const [menu, setMenu] = useState(false),
    [position, setPosition] = useState({ left: 0, top: 0 }),
    [tip, setTip] = useState(false),
    [processing, setProcessing] = useState(false),
    [error, setError] = useState('');
  const btn = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null),
    field = useRef<HTMLTextAreaElement>(null),
    upload = useRef<HTMLInputElement>(null),
    id = useId();
  const options = [
    { id: 'default' as ModelChoice, name: '默认', note: MODEL_NAMES[catalog.defaultId] },
    ...catalog.available.map((id) => ({
      id,
      name: MODEL_NAMES[id],
      note: id.endsWith('astra') ? '复杂推理' : '日常任务',
    })),
  ];
  useEffect(() => {
    if (focusTick) field.current?.focus();
  }, [focusTick]);
  useLayoutEffect(() => {
    if (!menu || !btn.current) return;
    const place = () => {
      const r = btn.current!.getBoundingClientRect(),
        h = popup.current?.offsetHeight ?? 192,
        w = popup.current?.offsetWidth ?? 218;
      setPosition({
        left: Math.max(8, Math.min(r.left, innerWidth - w - 8)),
        top: r.bottom + h + 12 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - h - 6),
      });
    };
    place();
    popup.current
      ?.querySelector<HTMLButtonElement>('[aria-checked=true]')
      ?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!btn.current?.contains(e.target as Node) && !popup.current?.contains(e.target as Node))
        setMenu(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [menu]);
  async function attach(selected: FileList | null) {
    if (!selected) return;
    setProcessing(true);
    setError('');
    try {
      const { parseAttachment } = await import('./attachments.ts');
      const next = [...files];
      for (const file of Array.from(selected)) {
        next.push(...(await parseAttachment(file)));
        if (next.length > 4) throw new Error('每次最多加入四份附件或扫描页。');
      }
      if (new Set(next.map((f) => f.name)).size !== next.length) throw new Error('附件名称重复。');
      setFiles(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProcessing(false);
      if (upload.current) upload.current.value = '';
    }
  }
  const ready =
    (!!value.trim() || files.length > 0) && !disabled && !processing && !!catalog.available.length;
  const used =
      (meter?.used ?? 0) +
      Math.ceil(value.length / 2) +
      files.reduce((n, f) => n + Math.ceil(f.text.length / 2) + (f.image ? 2200 : 0), 0),
    max = meter?.max ?? defaultWindow,
    pct = Math.min(100, Math.round((100 * used) / max));
  return (
    <form
      className={'composer ' + (compact ? 'composer-small' : '')}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit();
      }}
    >
      <textarea
        ref={field}
        aria-label={compact ? '继续修改应用' : '应用需求'}
        maxLength={3000}
        rows={compact ? 2 : 3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (ready) onSubmit();
          }
        }}
        placeholder={
          compact ? '提问、补充需求，或修改当前应用…' : '问个问题，上传资料，或描述你想做的应用…'
        }
      />
      {!!files.length && (
        <div className="attachment-chips">
          {files.map((f) => (
            <button
              type="button"
              key={f.name}
              onClick={() => setFiles(files.filter((x) => x !== f))}
              aria-label={'移除 ' + f.name}
            >
              {f.name}
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      {error && (
        <small className="field-error" role="alert">
          {error}
        </small>
      )}
      <div className="composer-actions">
        <div className="composer-left">
          <button
            type="button"
            ref={btn}
            className="model-button"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-controls={id}
            onClick={() => setMenu(!menu)}
          >
            <Cpu size={15} />
            {MODEL_NAMES[choice === 'default' ? catalog.defaultId : choice]}
            <ChevronDown size={13} />
          </button>
          <select
            className="delivery-mode"
            aria-label="交付形式"
            title="本次消息的交付形式"
            value={outputMode}
            disabled={disabled}
            onChange={(e) => onMode(e.target.value as OutputMode)}
          >
            <option value="auto">自动判断</option>
            <option value="page">生成网页</option>
            <option value="text">只要文字</option>
          </select>
          {documents && (
            <>
              <input
                hidden
                ref={upload}
                type="file"
                multiple
                accept=".txt,.md,.csv,.json,.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx"
                onChange={(e) => void attach(e.target.files)}
              />
              <button
                className="icon-button"
                type="button"
                title="添加附件"
                aria-label="添加附件"
                disabled={processing || disabled}
                onClick={() => upload.current?.click()}
              >
                {processing ? <LoaderCircle className="spin" size={15} /> : <Paperclip size={16} />}
              </button>
            </>
          )}
        </div>
        <div className="send-wrap">
          <span className="ctx-wrap">
            <button
              type="button"
              className="ctx-button"
              aria-label="会话上下文"
              aria-expanded={tip}
              onClick={() => setTip(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setTip(false);
              }}
              onMouseEnter={() => setTip(true)}
              onMouseLeave={() => setTip(false)}
              onFocus={() => setTip(true)}
              onBlur={() => setTip(false)}
            >
              <span
                className="ctx-ring"
                style={{ background: 'conic-gradient(#475bd4 ' + pct + '%,#dfe3ec 0)' }}
              />
              {tokenLabel(used)} / {tokenLabel(max)}
            </button>
            {tip && (
              <span className="ctx-tip" role="tooltip">
                <b>会话上下文窗口</b>
                {pct}% 已用（剩余 {100 - pct}%）
                <br />
                已用约 {used.toLocaleString()}，共 {max.toLocaleString()} tokens
                <small>
                  计入保留的对话、系统工具和当前草稿。上次实际输入{' '}
                  {meter?.lastInput?.toLocaleString() ?? '—'}，缓存 {meter?.cached.toLocaleString() ?? '—'}
                  。
                </small>
              </span>
            )}
          </span>
          <button
            type="submit"
            className="send-button"
            disabled={!ready}
            aria-label={compact ? '发送消息' : '发送需求'}
          >
            {disabled ? <LoaderCircle className="spin" size={16} /> : <ArrowUp size={17} />}
            <span>{compact ? '发送' : '发送需求'}</span>
          </button>
        </div>
      </div>
      {menu &&
        createPortal(
          <div
            ref={popup}
            className="model-menu model-portal"
            style={position}
            role="menu"
            id={id}
            aria-label="选择模型"
            onKeyDown={(e) => {
              const all = Array.from(e.currentTarget.querySelectorAll('button')),
                n = all.indexOf(document.activeElement as HTMLButtonElement);
              if (e.key === 'Escape' || e.key === 'Tab') {
                setMenu(false);
                if (e.key === 'Escape') btn.current?.focus();
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                all[(n + all.length + (e.key === 'ArrowDown' ? 1 : -1)) % all.length]?.focus();
              }
            }}
          >
            <small>选择模型</small>
            {options.map((o) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={o.id === choice}
                key={o.id}
                onClick={() => {
                  onChoice(o.id);
                  setMenu(false);
                  btn.current?.focus();
                }}
              >
                <span>
                  {o.name}
                  <em>{o.note}</em>
                </span>
                {choice === o.id && <Check size={15} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </form>
  );
}
