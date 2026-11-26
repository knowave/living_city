import { describe, expect, it, vi } from 'vitest'
import { ApiError, createApiClient, isAbortError } from './client'
import { mapMetaGuard } from './guards'

const META = {
  width: 512,
  height: 512,
  chunk_size: 32,
  chunks_x: 16,
  chunks_y: 16,
  tile_schema_version: 1,
  engine_area: { x: 0, y: 0, width: 128, height: 128 },
}

const respond = (status: number, body: string) => vi.fn<typeof fetch>(async () => new Response(body, { status }))
const json = (status: number, body: unknown) => respond(status, JSON.stringify(body))

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  )
  expect(e).toBeInstanceOf(ApiError)
  return e as ApiError
}

describe('createApiClient', () => {
  it('builds the URL from base + path + defined query params', async () => {
    const f = json(200, META)
    const api = createApiClient('/api/v1/', f)
    await expect(api.get('/worlds/w/map', mapMetaGuard, { query: { x_min: 0, x_max: 3, y_min: undefined } })).resolves.toEqual(META)
    expect(f.mock.calls[0][0]).toBe('/api/v1/worlds/w/map?x_min=0&x_max=3')
  })

  it('maps backend error bodies to code + status', async () => {
    const f = json(404, { error: { code: 'WORLD_NOT_FOUND', message: 'World not found' } })
    const e = await failure(createApiClient('/api/v1', f).get('/worlds/w/view', mapMetaGuard))
    expect([e.status, e.code, e.message]).toEqual([404, 'WORLD_NOT_FOUND', 'GET /worlds/w/view: World not found'])
  })

  it('keeps 422 validation details', async () => {
    const details = [{ loc: ['path', 'world_id'] }]
    const f = json(422, { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details } })
    const e = await failure(createApiClient('', f).get('/x', mapMetaGuard))
    expect([e.status, e.code, e.details]).toEqual([422, 'VALIDATION_ERROR', details])
  })

  it('non-JSON / unknown error bodies -> HTTP_ERROR', async () => {
    const e = await failure(createApiClient('', respond(502, '<html>bad gateway</html>')).get('/x', mapMetaGuard))
    expect([e.status, e.code]).toEqual([502, 'HTTP_ERROR'])
    const e2 = await failure(createApiClient('', json(500, { detail: 'boom' })).get('/x', mapMetaGuard))
    expect([e2.status, e2.code]).toEqual([500, 'HTTP_ERROR'])
  })

  it('guard failure or non-JSON 200 -> INVALID_RESPONSE with the path', async () => {
    const e = await failure(createApiClient('', json(200, { ...META, chunks_x: '16' })).get('/m', mapMetaGuard))
    expect([e.status, e.code, e.message]).toEqual([200, 'INVALID_RESPONSE', 'GET /m: invalid response, $.chunks_x: expected integer'])
    const e2 = await failure(createApiClient('', respond(200, 'nope')).get('/m', mapMetaGuard))
    expect(e2.code).toBe('INVALID_RESPONSE')
  })

  it('network failure -> NETWORK_ERROR status 0', async () => {
    const f = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch')
    })
    const e = await failure(createApiClient('', f).get('/m', mapMetaGuard))
    expect([e.status, e.code]).toEqual([0, 'NETWORK_ERROR'])
  })

  it('abort passes the AbortError through untouched', async () => {
    const ctl = new AbortController()
    const f = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    )
    const p = createApiClient('', f).get('/m', mapMetaGuard, { signal: ctl.signal })
    ctl.abort()
    const e = await p.catch((x: unknown) => x)
    expect(isAbortError(e)).toBe(true)
    expect(f.mock.calls[0][1]?.signal).toBe(ctl.signal)
  })
})
