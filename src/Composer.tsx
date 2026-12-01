import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, Check, ChevronDown, Cpu, LoaderCircle } from 'lucide-react';
import { MODEL_NAMES, type Catalog, type ModelChoice } from '../shared/types.ts';

type Props = {
  value: string;
  onChange: (s: string) => void;
  choice: ModelChoice;
  onChoice: (v: ModelChoice) => void;
  catalog: Catalog;
  disabled: boolean;
  compact?: boolean;
  onSubmit: () => void;
  focusTick?: number;
};
export function Composer({
  value,
  onChange,
  choice,
  onChoice,
  catalog,
  disabled,
  compact = false,
  onSubmit,
  focusTick = 0,
}: Props) {
  const [menu, setMenu] = useState(false),
    box = useRef<HTMLDivElement>(null),
    field = useRef<HTMLTextAreaElement>(null),
    menuButton = useRef<HTMLButtonElement>(null),
    id = useId();
  const options = [
    { id: 'default', name: '默认', note: MODEL_NAMES[catalog.defaultId] },
    ...catalog.available.map((m) => ({
      id: m,
      name: MODEL_NAMES[m],
      note: m.includes('astra') ? '复杂修改' : '日常生成',
    })),
  ] as { id: ModelChoice; name: string; note: string }[];
  useEffect(() => {
    if (focusTick) field.current?.focus();
  }, [focusTick]);
  useEffect(() => {
    if (!menu) return;
    box.current?.querySelector<HTMLButtonElement>('[role=menuitemradio][aria-checked=true]')?.focus();
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);
  const ready = !!value.trim() && !disabled && catalog.available.length > 0;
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
          compact ? '描述下一项修改…' : '描述你想做的应用，例如「一个能按阅读状态筛选的书单」…'
        }
      />
      <div className="composer-actions">
        <div className="model-area" ref={box}>
          <button
            type="button"
            ref={menuButton}
            className="model-button"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-controls={id}
            onClick={() => setMenu(!menu)}
          >
            <Cpu size={15} />
            {choice === 'default' ? MODEL_NAMES[catalog.defaultId] : MODEL_NAMES[choice]}
            <ChevronDown size={13} />
          </button>
          {menu && (
            <div
              className="model-menu"
              role="menu"
              id={id}
              aria-label="选择模型"
              onKeyDown={(e) => {
                const buttons = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
                );
                const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
                if (e.key === 'Escape') {
                  setMenu(false);
                  menuButton.current?.focus();
                }
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  buttons[
                    (i + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length
                  ]?.focus();
                }
                if (e.key === 'Tab') setMenu(false);
              }}
            >
              <small>选择模型</small>
              {options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={o.id === choice}
                  onClick={() => {
                    onChoice(o.id);
                    setMenu(false);
                    menuButton.current?.focus();
                  }}
                >
                  <span>
                    {o.name}
                    <em>{o.note}</em>
                  </span>
                  {choice === o.id && <Check size={15} />}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="send-wrap">
          {!compact && <kbd>⌘ / Ctrl ↵</kbd>}
          <button
            type="submit"
            className="send-button"
            disabled={!ready}
            aria-label={compact ? '发送修改' : '生成应用'}
          >
            {disabled ? <LoaderCircle size={16} className="spin" /> : <ArrowUp size={17} />}
            <span>{compact ? '发送' : '生成应用'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
