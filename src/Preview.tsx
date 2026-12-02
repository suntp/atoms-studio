import type { UiAudit } from '../shared/workbench.ts';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { VersionDetail, StateSnapshot, VisualEdit } from '../shared/types.ts';
import { api, errorText } from './api.ts';
import runtime from './preview-runtime.js?raw';

import visualLayer from '../shared/visual-layer.js?raw';
import frameEditor from './frame-editor.js?raw';
import { PreviewEditor, type Selection, type EditMode } from './PreviewEditor.tsx';
import { validEdits } from '../shared/visual.ts';

function frameDocument(v: VersionDetail) {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const data = JSON.stringify({
    html: v.artifact.html,
    css: v.artifact.css,
    js: v.artifact.js,
    edits: v.artifact.source?.edits ?? [],
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:where(:root){color-scheme:light;color:CanvasText}*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif}button,input,select,textarea{font:inherit}button{cursor:pointer}</style></head><body><div id="app"></div><script type="application/json" id="atoms-artifact">${data}</script><script nonce="${nonce}">const installVisualLayer = ${visualLayer};
const installFrameEditor = ${frameEditor};
${runtime}</script></body></html>`;
}
export type PreviewControl = { flush: () => Promise<void>; inspect: () => void };
type Props = {
  onReady?: () => void;
  inspection: boolean;
  busy: boolean;
  onSaved: () => Promise<void>;
  onAudit: (r: UiAudit) => void;
  data: VersionDetail;
  historical: boolean;
  onStatus: (s: string) => void;
  onError: (s: string) => void;
};
export const Preview = forwardRef<PreviewControl, Props>(function Preview(
  { data, historical, onStatus, onError, inspection, onAudit, busy, onSaved, onReady },
  ref,
) {
  const initial = data.artifact.source?.edits ?? [];
  const [edits, setEdits] = useState(initial),
    [mode, setMode] = useState<EditMode>('off'),
    [selected, setSelected] = useState<Selection[]>([]),
    [saving, setSaving] = useState(false);
  const port = useRef<MessagePort | null>(null),
    current = useRef(edits),
    modeRef = useRef(mode),
    retry = useRef({ key: '', body: '' });
  const dirty = JSON.stringify(edits) !== JSON.stringify(initial);
  const changeMode = (next: EditMode) => {
    modeRef.current = next;
    setMode(next);
    setSelected([]);
    port.current?.postMessage({ type: 'edit-mode', mode: next });
  };
  function publish(next: VisualEdit[]) {
    if (!validEdits(next)) {
      onError('所选元素或编辑内容超出可保存的范围。');
      return;
    }
    current.current = next;
    setEdits(next);
    port.current?.postMessage({ type: 'visual-edits', edits: next });
  }
  function patch(selectors: string[], styles?: Record<string, string>, texts?: Record<string, string>) {
    const map = new Map(current.current.map((p) => [p.selector, p]));
    for (const selector of selectors) {
      const p = map.get(selector) ?? { selector };
      map.set(selector, {
        ...p,
        ...(styles && { styles: { ...p.styles, ...styles } }),
        ...(texts && { texts: { ...p.texts, ...texts } }),
      });
    }
    publish([...map.values()]);
  }
  async function saveEdit() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await flush.current();
      const body = JSON.stringify(current.current);
      if (retry.current.body !== body) retry.current = { body, key: crypto.randomUUID() };
      await api('/versions/' + data.version.id + '/edits', 'POST', {
        requestId: retry.current.key,
        edits: current.current,
      });
      changeMode('off');
      await onSaved();
    } catch (e) {
      onError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  const holder = useRef<HTMLDivElement>(null),
    flush = useRef<() => Promise<void>>(() => Promise.resolve());
  const callbacks = useRef({ onStatus, onError, inspection, onAudit, onReady });
  callbacks.current = { onStatus, onError, inspection, onAudit, onReady };
  const inspect = useRef<() => void>(() => {});
  useImperativeHandle(ref, () => ({ flush: () => flush.current(), inspect: () => inspect.current() }), []);
  useEffect(() => {
    const host = holder.current!;
    let snapshot = data.state,
      connected = false,
      closed = false,
      seq = 0,
      rateStart = 0,
      calls = 0;
    const frame = document.createElement('iframe');
    frame.title = `${data.artifact.title}的可操作预览`;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    const channel = new MessageChannel();
    let textStart: VisualEdit[] | null = null;
    port.current = channel.port1;
    let auditPending = false;
    inspect.current = () => {
      if (
        !closed &&
        connected &&
        callbacks.current.inspection &&
        frame.clientWidth > 0 &&
        frame.clientHeight > 0
      ) {
        auditPending = true;
        channel.port1.postMessage({ type: 'inspect' });
      }
    };
    const waits = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: number }>();
    flush.current = () =>
      connected && !historical
        ? new Promise<void>((resolve, reject) => {
            const id = ++seq,
              timer = window.setTimeout(() => {
                waits.delete(id);
                reject(new Error('预览还有未确认的数据，请稍后再试。'));
              }, 75000);
            waits.set(id, { resolve, reject, timer });
            channel.port1.postMessage({ type: 'flush', id });
          })
        : Promise.resolve();
    channel.port1.onmessage = async ({ data: m }) => {
      if (closed || !m || typeof m !== 'object') return;
      if (m.type === 'selection') {
        if (Array.isArray(m.items)) setSelected(m.items.slice(0, 80));
        return;
      }
      if (m.type === 'edit-text-begin' && modeRef.current === 'text') {
        textStart = current.current;
        return;
      }
      if (m.type === 'edit-text-cancel' && modeRef.current === 'text') {
        if (textStart) publish(textStart);
        textStart = null;
        return;
      }
      if (m.type === 'edit-text') {
        if (
          !historical &&
          modeRef.current === 'text' &&
          typeof m.selector === 'string' &&
          Number.isInteger(m.index) &&
          typeof m.value === 'string'
        )
          patch([m.selector], undefined, { [m.index]: m.value });
        return;
      }
      if (m.type === 'booted') {
        callbacks.current.onReady?.();
        channel.port1.postMessage({ type: 'edit-mode', mode: modeRef.current });
        inspect.current();
        return;
      }
      if (m.type === 'audit' && auditPending && callbacks.current.inspection) {
        auditPending = false;
        try {
          const r = await api<UiAudit>('/versions/' + data.version.id + '/inspection', 'PUT', m.report);
          if (!closed) callbacks.current.onAudit(r);
        } catch (e) {
          if (!closed) callbacks.current.onError(errorText(e));
        }
        return;
      }
      if (m.type === 'flushed') {
        const wait = waits.get(m.id);
        if (wait) {
          waits.delete(m.id);
          clearTimeout(wait.timer);
          if (m.error) wait.reject(new Error(String(m.error).slice(0, 180)));
          else wait.resolve();
        }
        return;
      }
      if (m.type === 'runtime-error') {
        callbacks.current.onError(String(m.message ?? '预览运行异常').slice(0, 160));
        return;
      }
      if (m.type !== 'request' || !Number.isSafeInteger(m.id)) return;
      try {
        if (Date.now() - rateStart > 1000) {
          rateStart = Date.now();
          calls = 0;
        }
        if (++calls > 80) throw new Error('操作过快，请稍候。');
        if (m.op === 'save') {
          if (!Number.isSafeInteger(m.expectedRev) || m.expectedRev !== snapshot.rev)
            throw new Error('数据版本有冲突，请刷新预览。');
          if (!Object.hasOwn(m, 'value') || new Blob([JSON.stringify(m.value)]).size > 48000)
            throw new Error('保存数据超过大小限制。');
          if (historical) snapshot = { value: m.value, rev: snapshot.rev + 1 };
          else {
            callbacks.current.onStatus('保存中');
            snapshot = await api<StateSnapshot>('/versions/' + data.version.id + '/state', 'PUT', {
              value: m.value,
              expectedRev: m.expectedRev,
            });
            if (!closed) callbacks.current.onStatus('数据已保存');
          }
        } else if (m.op !== 'load') throw new Error('未知的状态操作。');
        if (!closed) channel.port1.postMessage({ type: 'reply', id: m.id, result: snapshot });
      } catch (e) {
        if (!closed) {
          const err = errorText(e);
          callbacks.current.onStatus('保存失败');
          callbacks.current.onError(err);
          channel.port1.postMessage({ type: 'reply', id: m.id, error: err });
        }
      }
    };
    frame.onload = () => {
      if (connected || closed) return;
      connected = true;
      frame.contentWindow?.postMessage({ type: 'atoms-connect' }, '*', [channel.port2]);
    };
    frame.srcdoc = frameDocument(data);
    host.replaceChildren(frame);
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const resize = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => inspect.current(), 250);
    });
    resize.observe(frame);
    return () => {
      resize.disconnect();
      clearTimeout(resizeTimer);
      closed = true;
      port.current = null;
      channel.port1.close();
      frame.onload = null;
      frame.remove();
      flush.current = () => Promise.resolve();
      for (const w of waits.values()) {
        clearTimeout(w.timer);
        w.reject(new Error('预览已切换。'));
      }
    };
  }, [data, historical]);
  return (
    <div className="preview-editor-shell">
      {!historical && (!busy || dirty) && (
        <PreviewEditor
          mode={mode}
          setMode={changeMode}
          selected={selected}
          dirty={dirty}
          saving={saving || busy}
          save={() => void saveEdit()}
          discard={() => {
            publish(initial);
            changeMode('off');
          }}
          style={(s) =>
            patch(
              selected.map((x) => x.selector),
              s,
            )
          }
        />
      )}
      <div className="preview-host" ref={holder} />
    </div>
  );
});
