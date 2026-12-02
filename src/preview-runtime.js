(() => {
  'use strict';
  const script = document.currentScript;
  const nonce = script.nonce;
  const node = document.getElementById('atoms-artifact');
  const artifact = JSON.parse(node.textContent);
  node.remove();
  const pending = new Map();
  let serial = Promise.resolve(),
    port,
    sequence = 0,
    lastFailure = '';
  function request(op, args = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('状态请求超时，请重试。'));
      }, 75000);
      pending.set(id, { resolve, reject, timer });
      port.postMessage({ type: 'request', id, op, ...args });
    });
  }
  function enqueue(action) {
    const task = serial.then(action);
    serial = task.then(
      () => {
        lastFailure = '';
      },
      (e) => {
        lastFailure = String(e.message || '保存失败');
      },
    );
    return task;
  }
  function report(e) {
    if (port) port.postMessage({ type: 'runtime-error', message: String(e.message || e).slice(0, 160) });
  }
  window.addEventListener('error', (e) => report(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => report(e.reason));
  window.addEventListener('message', function connect(event) {
    if (event.source !== parent || event.data?.type !== 'atoms-connect' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    port = event.ports[0];
    const root = document.getElementById('app');
    let editor, layer;
    port.onmessage = ({ data }) => {
      if (data.type === 'edit-mode') {
        editor?.mode(data.mode);
        return;
      }
      if (data.type === 'visual-edits') {
        layer?.update(data.edits);
        return;
      }
      if (data.type === 'inspect') {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const buttons = Array.from(
              document.querySelectorAll('button,input:not([type=hidden]),select,textarea,[role=button]'),
            );
            const unnamed = buttons.filter(
              (el) =>
                !(
                  (
                    el.getAttribute('aria-label') ||
                    el.getAttribute('aria-labelledby') ||
                    el.getAttribute('title') ||
                    el.textContent ||
                    ''
                  ).trim() ||
                  el.labels?.length ||
                  (el.type === 'submit' && el.value)
                ),
            );
            port.postMessage({
              type: 'audit',
              report: {
                width: innerWidth,
                height: innerHeight,
                overflow: document.documentElement.scrollWidth > innerWidth + 1,
                controls: buttons.length,
                unlabelled: unnamed.length,
                elements: document.querySelectorAll('#app *').length,
              },
            });
          }),
        );
        return;
      }
      if (data.type === 'flush') {
        serial.then(() => port.postMessage({ type: 'flushed', id: data.id, error: lastFailure }));
        return;
      }
      const call = pending.get(data.id);
      if (!call || data.type !== 'reply') return;
      clearTimeout(call.timer);
      pending.delete(data.id);
      if (data.error) call.reject(new Error(data.error));
      else call.resolve(data.result);
    };
    const state = Object.freeze({
      load: () => request('load'),
      save: (value, expectedRev) => enqueue(() => request('save', { value, expectedRev })),
      update: (fn) =>
        enqueue(async () => {
          const current = await request('load');
          return request('save', { value: fn(current.value), expectedRev: current.rev });
        }),
    });
    Object.defineProperty(window, 'atoms', {
      value: Object.freeze({ state }),
      writable: false,
      configurable: false,
    });
    const style = document.createElement('style');
    style.textContent = artifact.css;
    document.head.append(style);
    root.innerHTML = artifact.html;
    layer = installVisualLayer(root, artifact.edits || []);
    editor = installFrameEditor(root, (m) => port.postMessage(m));
    const behavior = document.createElement('script');
    behavior.nonce = nonce;
    behavior.textContent = artifact.js;
    document.body.append(behavior);
    port.postMessage({ type: 'booted' });
  });
})();
