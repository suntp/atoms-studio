import { healthy, mayBeSleeping, reconnect } from './connection.ts';
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  const idempotent =
    method === 'GET' ||
    method === 'PUT' ||
    !!(body && typeof body === 'object' && ('clientRequestId' in body || 'requestId' in body));
  if (method !== 'GET' && mayBeSleeping()) await reconnect();
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch('/api' + path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
        headers: serialized ? { 'Content-Type': 'application/json' } : undefined,
        body: serialized,
      });
    } catch {
      await reconnect();
      if (idempotent && attempt < 2) continue;
      throw new ApiError(0, '连接已恢复，请确认操作结果后再试。');
    }
    const json = response.headers.get('content-type')?.includes('application/json'),
      data = json ? await response.json().catch(() => null) : null;
    if (!json || !data) {
      if (
        attempt < 2 &&
        (response.ok || [502, 503, 504].includes(response.status)) &&
        (idempotent || response.ok)
      ) {
        await reconnect();
        continue;
      }
      throw new ApiError(response.status, '服务连接尚未恢复，请稍后重试。');
    }
    healthy();
    if (!response.ok) throw new ApiError(response.status, data.error ?? '服务暂时无法处理请求。');
    return data as T;
  }
  throw new ApiError(503, '暂时无法恢复连接。');
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请重试。';
}
export function shortDate(at: number) {
  const date = new Date(at),
    today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}
