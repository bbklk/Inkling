/** Same-origin JSON client. Holds the CSRF token in memory only. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }

  /** Structured `detail` objects carry machine-readable state, such as execution readiness on a 409. */
  get data(): Record<string, unknown> | null {
    return this.detail && typeof this.detail === 'object' && !Array.isArray(this.detail)
      ? (this.detail as Record<string, unknown>)
      : null
  }
}

let csrf: string | null = null
let onSignedOut: (() => void) | null = null

export const setCsrf = (token: string | null) => { csrf = token }
export const onUnauthorized = (handler: () => void) => { onSignedOut = handler }

function describe(status: number, detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    // FastAPI validation errors: [{loc, msg}]
    const parts = detail.map((d) => {
      const item = d as { loc?: unknown[]; msg?: string }
      const field = Array.isArray(item.loc) ? String(item.loc[item.loc.length - 1]) : ''
      return [field, item.msg].filter(Boolean).join(': ')
    })
    if (parts.length) return parts.join('. ')
  }
  if (status === 0) return 'The server could not be reached. Check your connection and try again.'
  if (status === 401) return 'Your session has ended. Log in again to continue.'
  if (status === 409) return 'This changed somewhere else. Reload the latest version and try again.'
  if (status === 429) return 'Too many requests. Wait a moment and try again.'
  if (status >= 500) return 'The server had a problem. Nothing was changed. Try again in a moment.'
  return `Request failed (${status}).`
}

export interface RequestOptions { signal?: AbortSignal; quiet401?: boolean }

export async function api<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError(0, null, describe(0, null))
  }

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try { payload = JSON.parse(text) } catch { payload = text }
  }

  if (!response.ok) {
    const detail = payload && typeof payload === 'object' && 'detail' in payload ? (payload as { detail: unknown }).detail : payload
    if (response.status === 401 && !options.quiet401) onSignedOut?.()
    throw new ApiError(response.status, detail, describe(response.status, detail))
  }

  if (payload && typeof payload === 'object' && 'csrf_token' in payload) {
    const token = (payload as { csrf_token?: unknown }).csrf_token
    if (typeof token === 'string') csrf = token
  }
  return payload as T
}

export const get = <T>(path: string, options?: RequestOptions) => api<T>('GET', path, undefined, options)
export const post = <T>(path: string, body?: unknown, options?: RequestOptions) => api<T>('POST', path, body ?? {}, options)
export const put = <T>(path: string, body: unknown, options?: RequestOptions) => api<T>('PUT', path, body, options)
