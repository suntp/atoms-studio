import { useRef } from 'react';
import { ArrowUp, LoaderCircle } from 'lucide-react';
import type { SendMode, Guidance } from '../shared/types.ts';
import type { KeyboardEvent } from 'react';
export function useSendKeys() {
  const composing = useRef(false),
    ended = useRef(-Infinity);
  return {
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      ended.current = performance.now();
    },
    onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        e.key !== 'Enter' ||
        e.shiftKey ||
        e.altKey ||
        e.nativeEvent.isComposing ||
        e.nativeEvent.keyCode === 229 ||
        composing.current ||
        performance.now() - ended.current < 24
      )
        return;
      e.preventDefault();
      if (!e.repeat) e.currentTarget.form?.requestSubmit();
    },
  };
}
export function MessageSend({
  busy,
  ready,
  posting,
  mode,
  change,
  label,
  phone = false,
}: {
  busy: boolean;
  ready: boolean;
  posting: boolean;
  mode: SendMode;
  change: (mode: SendMode) => void;
  label: string;
  phone?: boolean;
}) {
  const action = busy ? (mode === 'immediate' ? '立即发送' : '加入队列') : label;
  return (
    <>
      {busy && (
        <select
          aria-label="追加消息发送方式"
          title="立即发送会在当前任务的下一次模型调用中生效。加入队列会在当前任务完成后另起一轮。"
          className="send-mode"
          value={mode}
          disabled={posting}
          onChange={(e) => change(e.target.value as SendMode)}
        >
          <option value="immediate">立即发送</option>
          <option value="queue">加入队列</option>
        </select>
      )}
      <button
        type="submit"
        disabled={!ready}
        className={phone ? 'primary-action' : 'send-button'}
        aria-label={action}
        title={action + '（Enter 发送，Shift+Enter 换行）'}
      >
        {posting ? <LoaderCircle className="spin" size={16} /> : <ArrowUp size={17} />}
        {!busy && <span>{label}</span>}
      </button>
    </>
  );
}
export function GuidanceMessages({ items, closed }: { items?: Guidance[]; closed: boolean }) {
  if (!items?.length) return null;
  return (
    <div className="guidance-messages">
      {items.map((item) => (
        <div className="user-bubble" key={item.id}>
          <small>
            {item.attempt
              ? '已纳入第 ' + item.attempt + ' 次模型请求'
              : closed
                ? '任务已结束，本条尚未送达'
                : '已收到 · 等待下一次模型调用'}
          </small>
          <div>{item.prompt}</div>
          {!!item.files.length && <small>{item.files.join(' · ')}</small>}
        </div>
      ))}
    </div>
  );
}
