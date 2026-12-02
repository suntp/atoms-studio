import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Check, ChevronDown, Cpu, LoaderCircle, Paperclip, X } from 'lucide-react';
import { MODEL_NAMES, type Catalog, type ModelChoice } from '../shared/types.ts';
import { type ContextMeter, type OutputMode, type Upload } from '../shared/workbench.ts';
import { errorText } from './api.ts';
import { ContextGauge } from './ContextGauge.tsx';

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
  queue?: boolean;
  onSubmit: () => void;
  focusTick?: number;
  meter?: ContextMeter;
  contextMax: number;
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
  queue = false,
  onSubmit,
  focusTick = 0,
  meter,
  contextMax,
  files,
  setFiles,
  documents,
}: Props) {
  const [menu, setMenu] = useState(false),
    [position, setPosition] = useState({ left: 0, top: 0 }),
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
    popup.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus({ preventScroll: true });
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
  const attached = useRef(files),
    chain = useRef(Promise.resolve()),
    outstanding = useRef(0);
  attached.current = files;
  function attach(selected: FileList | File[] | null, clipboard = false) {
    if (!selected?.length || disabled) return;
    const batch = Array.from(selected);
    setProcessing(true);
    setError('');
    outstanding.current++;
    chain.current = chain.current
      .then(async () => {
        const { parseAttachment } = await import('./attachments.ts');
        const added: Upload[] = [];
        for (const item of batch) {
          const file = clipboard
            ? new File(
                [item],
                '粘贴图片-' +
                  crypto.randomUUID().slice(0, 8) +
                  '.' +
                  (item.type === 'image/jpeg' ? 'jpg' : item.type.split('/')[1]),
                { type: item.type },
              )
            : item;
          added.push(...(await parseAttachment(file)));
        }
        const next = [...attached.current, ...added];
        if (next.length > 4) throw Error('每次最多加入四份附件或扫描页。');
        if (new Set(next.map((f) => f.name)).size !== next.length) throw Error('附件名称重复。');
        attached.current = next;
        setFiles(next);
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => {
        outstanding.current--;
        if (!outstanding.current) setProcessing(false);
        if (upload.current) upload.current.value = '';
      });
  }
  const ready =
    (!!value.trim() || files.length > 0) && !disabled && !processing && !!catalog.available.length;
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
        disabled={disabled}
        onPaste={(e) => {
          const images = Array.from(e.clipboardData.items)
            .filter((x) => x.kind === 'file' && x.type.startsWith('image/'))
            .map((x) => x.getAsFile())
            .filter((f): f is File => f !== null);
          if (!images.length) return;
          if (!e.clipboardData.getData('text/plain')) e.preventDefault();
          if (!documents) {
            setError('请先在插件市场启用附件解析。');
            return;
          }
          attach(images, true);
        }}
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
              {f.image && (
                <img
                  alt=""
                  width="28"
                  height="24"
                  src={'data:' + f.image.mime + ';base64,' + f.image.data}
                />
              )}{' '}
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
          <ContextGauge
            meter={meter}
            max={contextMax}
            model={choice === 'default' ? catalog.defaultId : choice}
            value={value}
            files={files}
          />
          <button
            type="submit"
            className="send-button"
            disabled={!ready}
            aria-label={queue ? '加入队列' : compact ? '发送消息' : '发送需求'}
          >
            {disabled ? <LoaderCircle className="spin" size={16} /> : <ArrowUp size={17} />}
            <span>{queue ? '加入队列' : compact ? '发送' : '发送需求'}</span>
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
