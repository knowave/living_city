import { describe, expect, it, vi } from 'vitest'
import { ApiError, createApiClient } from './client'
import { createDataSource } from './dataSource'
import { chunk, summary, view, WORLD } from './fixtures.test-util'
import { RestDataSource } from './restDataSource'
import { emptyLiveState } from './snapshot'

// Static import graph from restDataSource.ts / dataSource.ts must never reach mock code (dynamic import() is allowed).
const sources = import.meta.glob<string>('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })
const MOCK_MODULES = [
  '/src/render/map/generator.ts',
  '/src/render/citizens/mock/mockEngine.ts',
  '/src/render/citizens/mock/travelTime.ts',
  '/src/api/mockDataSource.ts',
]

function staticImports(file: string): string[] {
  const src = sources[file]
  if (src === undefined) throw new Error(`unresolved module ${file}`)
  const dir = file.slice(0, file.lastIndexOf('/'))
  const out: string[] = []
  for (const m of src.matchAll(/^(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) {
    const parts = `${dir}/${m[1]}`.split('/')
    const stack: string[] = []
    for (const p of parts) {
      if (p === '..') stack.pop()
      else if (p && p !== '.') stack.push(p)
    }
    const base = `/${stack.join('/')}`
    out.push(['.ts', '.tsx', '/index.ts', ''].map((ext) => base + ext).find((c) => c in sources) ?? base)
  }
  return out
}

function closure(entry: string): Set<string> {
  const seen = new Set<string>()
  const todo = [entry]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    todo.push(...staticImports(f))
  }
  return seen
}

describe('REST data source isolation (AC3)', () => {
  it('restDataSource.ts and dataSource.ts never statically import mock modules', () => {
    for (const entry of ['/src/api/restDataSource.ts', '/src/api/dataSource.ts']) {
      const graph = closure(entry)
      expect(graph.has('/src/api/client.ts')).toBe(true) // walker sanity
      for (const m of MOCK_MODULES) expect(graph.has(m), `${entry} reaches ${m}`).toBe(false)
    }
  })

  it('REST scene entry modules never statically import mock modules', () => {
    for (const entry of ['/src/render/chunks/chunkFetcher.ts', '/src/render/RestCityScene.tsx', '/src/ui/RestWorld.tsx']) {
      const graph = closure(entry)
      for (const m of MOCK_MODULES) expect(graph.has(m), `${entry} reaches ${m}`).toBe(false)
    }
  })

  it('the walker does see mock imports where they exist', () => {
    expect(closure('/src/api/mockDataSource.ts').has('/src/render/map/generator.ts')).toBe(true)
  })
})

const fetchOf = (routes: Record<string, unknown>) =>
  vi.fn<typeof fetch>(async (url) => {
    const path = String(url).split('?')[0]
    return path in routes
      ? new Response(JSON.stringify(routes[path]))
      : new Response(JSON.stringify({ error: { code: 'NOT_ROUTED', message: path } }), { status: 404 })
  })

describe('RestDataSource', () => {
  const base = `/api/v1/worlds/${WORLD}`

  it('getView stores as_of_tick / event_cursor exactly and freezes the snapshot', async () => {
    const ds = new RestDataSource(createApiClient('/api/v1', fetchOf({ [`${base}/view`]: view() })), WORLD)
    const s = await ds.getView()
    expect([s.worldId, s.as_of_tick, s.event_cursor, s.citizens.length]).toEqual([WORLD, 10, 1050, 1])
    expect(s.citizens[0].movement).toEqual(view().citizens[0].movement)
    expect(Object.isFrozen(s) && Object.isFrozen(s.citizens)).toBe(true)
    expect(emptyLiveState(s).eventCursor).toBe(1050)
  })

  it('getView rejects a view for another world', async () => {
    const other = view()
    other.world.world_id = '99999999-2222-4333-8444-555555555555'
    const ds = new RestDataSource(createApiClient('/api/v1', fetchOf({ [`${base}/view`]: other })), WORLD)
    await expect(ds.getView()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('getChunks sends the inclusive chunk range as query params', async () => {
    const f = fetchOf({ [`${base}/chunks`]: [chunk()] })
    await new RestDataSource(createApiClient('/api/v1', f), WORLD).getChunks({ x_min: 0, x_max: 2, y_min: 1, y_max: 3 })
    expect(f.mock.calls[0][0]).toBe(`${base}/chunks?x_min=0&x_max=2&y_min=1&y_max=3`)
  })

  it('pages and details hit the documented paths', async () => {
    const f = fetchOf({ [`${base}/summary`]: summary() })
    const ds = new RestDataSource(createApiClient('/api/v1', f), WORLD)
    await expect(ds.getSummary()).resolves.toEqual(summary())
    await ds.getCompanyEmployees('c1', { limit: 50, offset: 50 }).catch(() => {})
    await ds.getBuilding('b1').catch(() => {})
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      `${base}/summary`,
      `${base}/companies/c1/employees?limit=50&offset=50`,
      `${base}/buildings/b1`,
    ])
  })
})

describe('createDataSource', () => {
  it('mock source loads lazily and serves generated data', async () => {
    const ds = await createDataSource({ source: 'mock', apiBaseUrl: '/api/v1' })
    expect(ds.kind).toBe('mock')
    const s = await ds.getView()
    expect([s.as_of_tick, s.citizens.length > 0, s.buildings.length > 0]).toEqual([0, true, true])
    expect(s.citizens.every((c) => c.movement === null)).toBe(true)
    expect((await ds.getChunks({ x_min: 0, x_max: 1, y_min: 0, y_max: 0 })).length).toBe(2)
    await expect(ds.getSummary()).rejects.toBeInstanceOf(ApiError)
  })

  it('rest source uses the configured world', async () => {
    const ds = await createDataSource({ source: 'rest', apiBaseUrl: '/api/v1', worldId: WORLD })
    expect([ds.kind, ds.worldId]).toEqual(['rest', WORLD])
  })
})
