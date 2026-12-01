export type ConnectionState = 'ready' | 'recovering' | 'offline';
let state: ConnectionState = 'ready',
  lastReady = 0;
let wake: Promise<void> | undefined;
export const connectionState = () => state;
function setState(next: ConnectionState) {
  if (state !== next) {
    state = next;
    window.dispatchEvent(new Event('atoms:connection'));
  }
}
export function healthy() {
  lastReady = Date.now();
  setState('ready');
}
export const mayBeSleeping = () => Date.now() - lastReady > 180000;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export function reconnect(): Promise<void> {
  if (wake) return wake;
  setState(navigator.onLine ? 'recovering' : 'offline');
  wake = (async () => {
    const deadline = Date.now() + 70000;
    let delay = 350;
    while (Date.now() < deadline) {
      try {
        const r = await fetch('/healthz?connect=' + Date.now(), {
          cache: 'no-store',
          signal: AbortSignal.timeout(5500),
        });
        if (r.ok && r.headers.get('content-type')?.includes('application/json') && (await r.json()).ok) {
          healthy();
          return;
        }
      } catch {
        /* Retry the same connection while Railway resumes. */
      }
      setState(navigator.onLine ? 'recovering' : 'offline');
      await pause(delay);
      delay = Math.min(2800, delay * 1.7);
    }
    throw new Error('连接尚未恢复。输入已保留，回到页面或恢复网络后会自动重连。');
  })().finally(() => {
    wake = undefined;
  });
  return wake;
}
