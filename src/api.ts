export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body !== undefined
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
  } catch {
    throw new ApiError(0, '网络连接已中断，请重试。');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null)
    throw new ApiError(response.status, data?.error ?? '服务暂时无法连接。');
  return data as T;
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
