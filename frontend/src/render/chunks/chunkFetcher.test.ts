import { describe, expect, it, vi } from 'vitest'
import type { ChunkRange } from '../../api/types'
import { chunkKey } from '../map/tiles'
import type { Chunk, ChunkDTO, ChunkKey } from '../map/types'
import { assertMapMeta, ChunkFetcher, coalesceRanges } from './chunkFetcher'

const dto = (x: number, y: number): ChunkDTO => ({
  id: `c${x}-${y}`, world_id: 'w', chunk_x: x, chunk_y: y, chunk_size: 32,
  terrain_tiles: new Array(1024).fill(0), road_tiles: new Array(1024).fill(0), schema_version: 1, revision: 0,
})
const K = (...xy: [number, number][]): Set<ChunkKey> => new Set(xy.map(([x, y]) => chunkKey(x, y)))
const flush = () => new Promise((r) => setTimeout(r, 0))

function fake() {
  const calls: { range: ChunkRange; signal?: AbortSignal; resolve: () => void; reject: (e: unknown) => void }[] = []
  const source = {
    getChunks: (range: ChunkRange, signal?: AbortSignal) =>
      new Promise<ChunkDTO[]>((res, rej) => {
        const out: ChunkDTO[] = []
        for (let y = range.y_min; y <= range.y_max; y++) for (let x = range.x_min; x <= range.x_max; x++) out.push(dto(x, y))
        calls.push({ range, signal, resolve: () => res(out), reject: rej })
      }),
  }
  return { calls, source }
}

describe('coalesceRanges', () => {
  it('merges spans and equal adjacent rows; splits gaps', () => {
    expect(coalesceRanges(K([0, 0], [1, 0], [0, 1], [1, 1], [5, 1]))).toEqual([
      { x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
      { x_min: 5, x_max: 5, y_min: 1, y_max: 1 },
    ])
    expect(coalesceRanges([])).toEqual([])
  })
})

describe('assertMapMeta', () => {
  it('accepts 32/16 and rejects others', () => {
    expect(() => assertMapMeta({ chunk_size: 32, chunks_x: 16, chunks_y: 16 })).not.toThrow()
    expect(() => assertMapMeta({ chunk_size: 64, chunks_x: 8, chunks_y: 8 })).toThrow()
  })
})

describe('ChunkFetcher', () => {
  it('requests one coalesced range, fills the cache, notifies', async () => {
    const { calls, source } = fake()
    const chunks = new Map<ChunkKey, Chunk>()
    const onLoaded = vi.fn()
    const f = new ChunkFetcher(source, chunks, { onLoaded })
    f.ensure(K([0, 0], [1, 0], [0, 1], [1, 1]))
    expect(calls.map((c) => c.range)).toEqual([{ x_min: 0, x_max: 1, y_min: 0, y_max: 1 }])
    calls[0].resolve()
    await flush()
    expect([...chunks.keys()].sort()).toEqual(['0,0', '0,1', '1,0', '1,1'])
    expect(onLoaded).toHaveBeenCalledTimes(1)
    expect(f.inflightCount).toBe(0)
  })

  it('dedupes in-flight and cached keys', async () => {
    const { calls, source } = fake()
    const f = new ChunkFetcher(source, new Map())
    f.ensure(K([0, 0], [1, 0]))
    f.ensure(K([0, 0], [1, 0], [2, 0])) // only 2,0 is new
    expect(calls.map((c) => c.range.x_min)).toEqual([0, 2])
    calls.forEach((c) => c.resolve())
    await flush()
    f.ensure(K([0, 0], [1, 0], [2, 0]))
    expect(calls.length).toBe(2)
  })

  it('dispose aborts in-flight and ignores late results', async () => {
    const { calls, source } = fake()
    const chunks = new Map<ChunkKey, Chunk>()
    const onLoaded = vi.fn()
    const f = new ChunkFetcher(source, chunks, { onLoaded })
    f.ensure(K([0, 0]))
    f.dispose()
    expect(calls[0].signal?.aborted).toBe(true)
    calls[0].resolve()
    await flush()
    expect(chunks.size).toBe(0)
    expect(onLoaded).not.toHaveBeenCalled()
    f.ensure(K([3, 3]))
    expect(calls.length).toBe(1)
  })

  it('error keeps cached chunks, reports, and retries on next ensure', async () => {
    const { calls, source } = fake()
    const chunks = new Map<ChunkKey, Chunk>()
    const onError = vi.fn()
    const f = new ChunkFetcher(source, chunks, { onError })
    f.ensure(K([0, 0]))
    calls[0].resolve()
    await flush()
    f.ensure(K([0, 0], [1, 0]))
    calls[1].reject(new Error('boom'))
    await flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(chunks.has('0,0')).toBe(true)
    f.ensure(K([0, 0], [1, 0]))
    expect(calls.length).toBe(3)
  })

  it('evicts least-recently-used chunks outside the active set only', async () => {
    const { calls, source } = fake()
    const chunks = new Map<ChunkKey, Chunk>()
    const f = new ChunkFetcher(source, chunks, { maxCached: 3 })
    f.ensure(K([0, 0], [1, 0], [2, 0]))
    calls[0].resolve()
    await flush()
    f.ensure(K([2, 0], [3, 0])) // 2,0 touched; 3,0 in flight
    calls[1].resolve()
    await flush() // 4 cached > cap 3: oldest non-active (0,0) goes
    expect([...chunks.keys()].sort()).toEqual(['1,0', '2,0', '3,0'])
    f.ensure(K([1, 0], [2, 0], [3, 0], [4, 0]))
    calls[2].resolve()
    await flush() // active (4) exceeds cap (3): nothing active is evicted
    expect(chunks.size).toBe(4)
  })
})
