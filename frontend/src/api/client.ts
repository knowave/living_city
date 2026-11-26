import type { Guard } from './guards'

// Client-side codes (backend codes such as WORLD_NOT_FOUND pass through unchanged)
export const ClientErrorCode = {
  NETWORK: 'NETWORK_ERROR', // fetch rejected (server down, CORS, DNS)
  HTTP: 'HTTP_ERROR', // non-2xx without a backend {error:{code}} body
  INVALID_RESPONSE: 'INVALID_RESPONSE', // body not JSON or failed the runtime guard
  NOT_SUPPORTED: 'NOT_SUPPORTED', // operation not available in this data source (mock)
} as const

// status 0 = no HTTP response (network / client-side)
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const isAbortError = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError'

export type Query = Record<string, string | number | undefined>

export interface ApiClient {
  // Rejects with ApiError, or with the AbortError (DOMException) untouched when `signal` aborts.
  get<T>(path: string, guard: Guard<T>, opts?: { query?: Query; signal?: AbortSignal }): Promise<T>
}

export function createApiClient(baseUrl: string, fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)): ApiClient {
  const base = baseUrl.replace(/\/+$/, '')
  return {
    async get<T>(path: string, guard: Guard<T>, opts: { query?: Query; signal?: AbortSignal } = {}): Promise<T> {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) qs.set(k, String(v))
      const url = `${base}${path}${qs.size ? `?${qs}` : ''}`
      const what = `GET ${path}`

      let res: Response
      try {
        res = await fetchFn(url, { signal: opts.signal, headers: { Accept: 'application/json' } })
      } catch (e) {
        if (isAbortError(e)) throw e
        throw new ApiError(0, ClientErrorCode.NETWORK, `${what}: network error (${String(e)})`)
      }

      let body: unknown
      try {
        body = await res.json()
      } catch (e) {
        if (isAbortError(e)) throw e
        if (res.ok) throw new ApiError(res.status, ClientErrorCode.INVALID_RESPONSE, `${what}: response is not JSON`)
        body = undefined
      }

      if (!res.ok) {
        // backend error body: {"error": {"code", "message", "details"?}} (docs/04-development/05-api-convention.md)
        const err = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined)?.error
        if (err && typeof err.code === 'string') {
          const msg = typeof err.message === 'string' ? err.message : err.code
          throw new ApiError(res.status, err.code, `${what}: ${msg}`, err.details)
        }
        throw new ApiError(res.status, ClientErrorCode.HTTP, `${what}: HTTP ${res.status}`)
      }

      const problem = guard(body, '$')
      if (problem) throw new ApiError(res.status, ClientErrorCode.INVALID_RESPONSE, `${what}: invalid response, ${problem}`)
      return body as T
    },
  }
}
