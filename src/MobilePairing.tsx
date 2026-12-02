import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, QrCode, Smartphone, X } from 'lucide-react';
import type { DesktopMobile, MobilePermission, MobileReview } from '../shared/mobile.ts';
import { api, errorText } from './api.ts';
type Invitation = { id: string; secret: string };
function newInvitation(): Invitation {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return {
    id: crypto.randomUUID(),
    secret: btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, ''),
  };
}
function saved(key: string): Invitation | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
export function ReviewReceipt({ review }: { review: MobileReview }) {
  return (
    <div className={'review-receipt ' + (review.verdict === 'pass' ? 'passed' : 'changes')}>
      <b>
        v{review.number} · {review.verdict === 'pass' ? '验收通过' : '需调整'}
      </b>
      <small>
        预览视口 {review.width} × {review.height} · {new Date(review.at).toLocaleString()}
      </small>
      {review.note && <p>{review.note}</p>}
    </div>
  );
}
export function MobilePairing({
  project,
  version,
  onActivity,
}: {
  project: string;
  version: string | null;
  onActivity: () => void;
}) {
  const base = '/projects/' + project + '/mobile',
    key = 'atoms.pair.' + project;
  const [open, show] = useState(false),
    [data, setData] = useState<DesktopMobile | null>(null),
    [invite, setInvite] = useState<Invitation | null>(() => saved(key)),
    [qr, setQr] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    order = useRef(0),
    last = useRef<{ id: string; activity: number } | null>(null),
    changed = useRef(onActivity);
  changed.current = onActivity;
  const remember = useCallback(
    (value: Invitation | null) => {
      setInvite(value);
      try {
        if (value) sessionStorage.setItem(key, JSON.stringify(value));
        else sessionStorage.removeItem(key);
      } catch {
        /* The open panel can still pair. */
      }
    },
    [key],
  );
  const accept = useCallback(
    (r: DesktopMobile) => {
      setData(r);
      if (r.pair && last.current?.id === r.pair.id && last.current.activity !== r.pair.activity)
        changed.current();
      last.current = r.pair ? { id: r.pair.id, activity: r.pair.activity } : null;
      if (r.pair?.phase !== 'invited') remember(null);
    },
    [remember],
  );
  const phase = data?.pair?.phase;
  useEffect(() => {
    let live = true,
      running = false,
      again = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      clearTimeout(timer);
      if (!live || document.hidden) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      const n = ++order.current;
      try {
        const r = await api<DesktopMobile>(
          base + (version ? '?version=' + encodeURIComponent(version) : ''),
        );
        if (live && n === order.current) accept(r);
      } catch (e) {
        if (live && open && n === order.current) setError(errorText(e));
      } finally {
        running = false;
        if (live && !document.hidden && (again || open || phase)) {
          const soon = again;
          again = false;
          timer = setTimeout(load, soon ? 0 : 2500);
        }
      }
    }
    const visible = () => {
      if (!document.hidden) void load();
    };
    void load();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
    };
  }, [base, open, phase, version, accept]);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      setCopied(false);
      setError('');
    } else dialog.current?.close();
  }, [open]);
  const url =
    data?.pair?.phase === 'invited' && invite?.id === data.pair.id
      ? location.origin + '/connect/' + invite.id + '#' + invite.secret
      : '';
  useEffect(() => {
    let live = true;
    setQr('');
    if (open && url)
      import('qrcode')
        .then((m) =>
          m.default.toDataURL(url, {
            width: 232,
            margin: 4,
            errorCorrectionLevel: 'M',
            color: { dark: '#17202b', light: '#ffffff' },
          }),
        )
        .then((image) => {
          if (live) setQr(image);
        })
        .catch(() => {
          if (live) setError('二维码生成失败，可复制配对链接。');
        });
    return () => {
      live = false;
    };
  }, [open, url]);
  async function act(fn: () => Promise<DesktopMobile>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      order.current++;
      accept(result);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function issue() {
    void act(async () => {
      const i = newInvitation();
      const r = await api<DesktopMobile>(base, 'POST', { requestId: i.id, secret: i.secret });
      remember(i);
      return r;
    });
  }
  const pair = data?.pair;
  function approve(permission: MobilePermission) {
    if (pair)
      void act(() => api(base + '/' + pair.id, 'PUT', { action: 'approve', code: pair.code, permission }));
  }
  return (
    <>
      <button
        className="mobile-connect-button"
        onClick={() => show(true)}
        title={data?.review ? '查看手机验收结果' : '连接手机浏览器'}
      >
        <Smartphone size={15} />
        {phase === 'active' ? '手机已连接' : phase === 'claimed' ? '手机待确认' : '手机接续'}
        {data?.review && (
          <span className="mobile-result-dot" aria-label={'v' + data.review.number + ' 有验收记录'} />
        )}
      </button>
      <dialog
        ref={dialog}
        className="pair-dialog"
        aria-labelledby={'pair-title-' + project}
        onCancel={() => show(false)}
        onClick={(e) => {
          if (e.target === dialog.current) show(false);
        }}
      >
        <div className="pair-content">
          <header>
            <div>
              <Smartphone size={18} />
              <h2 id={'pair-title-' + project}>手机接续</h2>
            </div>
            <button aria-label="关闭手机接续" onClick={() => show(false)}>
              <X size={18} />
            </button>
          </header>
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          {!data ? (
            <p>正在读取连接状态…</p>
          ) : !pair ? (
            <>
              <p>让手机接续这个云端项目。扫码后，由你在这里核对数字并选择权限。</p>
              <button className="primary-action" disabled={busy} onClick={issue}>
                <QrCode size={16} />
                生成配对码
              </button>
            </>
          ) : pair.phase === 'invited' ? (
            <>
              <p>
                用手机相机扫码，再在手机浏览器点击「申请连接」。二维码将在{' '}
                {new Date(pair.expiresAt).toLocaleTimeString()} 失效。
              </p>
              {qr && <img className="pair-qr" src={qr} width={232} height={232} alt="手机接续二维码" />}
              {url ? (
                <button
                  disabled={busy}
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(url)
                      .then(() => setCopied(true))
                      .catch(() => setError('请使用手机相机扫描二维码。'))
                  }
                >
                  <Copy size={14} />
                  {copied ? '已复制配对链接' : '复制配对链接'}
                </button>
              ) : (
                <p>配对码在创建它的浏览器标签页中。也可以结束这次配对后重新生成。</p>
              )}
              {['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && (
                <small>手机需要能访问同一地址。跨设备体验可使用公开部署的工作台。</small>
              )}
            </>
          ) : pair.phase === 'claimed' ? (
            <>
              <p>请核对手机上显示的六位数字，匹配后选择权限。</p>
              <strong className="pair-code">{pair.code}</strong>
              <p>
                两种权限都可查看最近 12
                条对话并试用预览。允许续聊还可提交版本验收和追加消息，使用本工作区的生成预算。
              </p>
              <div className="pair-choices">
                <button disabled={busy} onClick={() => approve('view')}>
                  仅允许查看
                </button>
                <button className="primary-action" disabled={busy} onClick={() => approve('control')}>
                  允许续聊与验收
                </button>
              </div>
            </>
          ) : (
            <>
              <b className="pair-active">
                手机已连接 · {pair.permission === 'view' ? '仅查看' : '可续聊与验收'}
              </b>
              <p>
                授权仅限本项目，有效至 {new Date(pair.expiresAt).toLocaleString()}
                。关闭桌面标签页后任务继续在云端运行。
              </p>
            </>
          )}
          {pair && (
            <button
              className="end-pair"
              disabled={busy}
              onClick={() => void act(() => api(base + '/' + pair.id, 'PUT', { action: 'end' }))}
            >
              {pair.phase === 'active' ? '结束手机连接' : '取消配对'}
            </button>
          )}
          {data?.review && (
            <section>
              <h3>所选版本的手机验收</h3>
              <ReviewReceipt review={data.review} />
            </section>
          )}
        </div>
      </dialog>
    </>
  );
}
