import type { ChunkRange } from '../../api/types'
import { toChunk } from '../map/mapper'
import { chunkKey } from '../map/tiles'
import { CHUNK_SIZE, CHUNKS_PER_SIDE, type Chunk, type ChunkDTO, type ChunkKey } from '../map/types'

export interface ChunkSource {
  getChunks(range: ChunkRange, signal?: AbortSignal): Promise<ChunkDTO[]>
}

export const DEFAULT_MAX_CACHED_CHUNKS = 128

/** /map must agree with the render constants; mismatch is a hard error for the UI. */
export function assertMapMeta(meta: { chunk_size: number; chunks_x: number; chunks_y: number }): void {
  if (meta.chunk_size !== CHUNK_SIZE || meta.chunks_x !== CHUNKS_PER_SIDE || meta.chunks_y !== CHUNKS_PER_SIDE) {
    throw new Error(`unsupported map grid ${meta.chunks_x}x${meta.chunks_y} chunk_size ${meta.chunk_size}`)
  }
}

const parse = (k: ChunkKey): [number, number] => {
  const [x, y] = k.split(',').map(Number)
  return [x, y]
}

/** Missing keys -> few inclusive rectangles: contiguous x-spans per row, equal spans on adjacent rows merged. */
export function coalesceRanges(keys: Iterable<ChunkKey>): ChunkRange[] {
  const rows = new Map<number, number[]>()
  for (const k of keys) {
    const [x, y] = parse(k)
    rows.set(y, [...(rows.get(y) ?? []), x])
  }
  const ranges: ChunkRange[] = []
  for (const y of [...rows.keys()].sort((a, b) => a - b)) {
    const xs = rows.get(y)!.sort((a, b) => a - b)
    let start = xs[0]
    xs.forEach((x, i) => {
      if (i + 1 < xs.length && xs[i + 1] === x + 1) return
      const prev = ranges.find((r) => r.x_min === start && r.x_max === x && r.y_max === y - 1)
      if (prev) prev.y_max = y
      else ranges.push({ x_min: start, x_max: x, y_min: y, y_max: y })
      start = xs[i + 1]
    })
  }
  return ranges
}

export interface ChunkFetcherOptions {
  maxCached?: number
  onLoaded?: () => void
  onError?: (e: unknown) => void
  onWarn?: (msg: string) => void
}

/**
 * Lazy /chunks loader for one world. Fills the shared `chunks` map (city.chunks).
 * One AbortController per instance; dispose() aborts everything in flight.
 * Errors never remove cached chunks.
 */
export class ChunkFetcher {
  private readonly controller = new AbortController()
  private readonly inflight = new Set<ChunkKey>()
  private readonly max: number
  private readonly source: ChunkSource
  private readonly chunks: Map<ChunkKey, Chunk>
  private readonly opts: ChunkFetcherOptions
  private active: ReadonlySet<ChunkKey> = new Set()

  constructor(source: ChunkSource, chunks: Map<ChunkKey, Chunk>, opts: ChunkFetcherOptions = {}) {
    this.source = source
    this.chunks = chunks
    this.opts = opts
    this.max = opts.maxCached ?? DEFAULT_MAX_CACHED_CHUNKS
  }

  get inflightCount(): number {
    return this.inflight.size
  }

  /** Call with the current active (visible + ring) set. */
  ensure(active: ReadonlySet<ChunkKey>): void {
    if (this.controller.signal.aborted) return
    this.active = active
    const missing: ChunkKey[] = []
    for (const key of active) {
      const cached = this.chunks.get(key)
      if (cached) {
        this.chunks.delete(key) // LRU touch: re-insert at the newest end
        this.chunks.set(key, cached)
      } else if (!this.inflight.has(key)) missing.push(key)
    }
    this.evict()
    for (const range of coalesceRanges(missing)) this.fetch(range)
  }

  dispose(): void {
    this.controller.abort()
    this.inflight.clear()
  }

  private fetch(range: ChunkRange): void {
    const keys: ChunkKey[] = []
    for (let y = range.y_min; y <= range.y_max; y++)
      for (let x = range.x_min; x <= range.x_max; x++) keys.push(chunkKey(x, y))
    keys.forEach((k) => this.inflight.add(k))
    const { signal } = this.controller
    this.source
      .getChunks(range, signal)
      .then((dtos) => {
        if (signal.aborted) return
        let unknown = 0
        for (const dto of dtos) {
          const key = chunkKey(dto.chunk_x, dto.chunk_y)
          if (keys.includes(key)) this.chunks.set(key, toChunk(dto, (n) => (unknown += n)))
        }
        if (unknown > 0) this.opts.onWarn?.(`map: ${unknown} unknown tile value(s) replaced with defaults`)
        keys.forEach((k) => this.inflight.delete(k))
        this.evict()
        this.opts.onLoaded?.()
      })
      .catch((e) => {
        if (signal.aborted) return
        keys.forEach((k) => this.inflight.delete(k)) // retried on the next ensure()
        this.opts.onError?.(e)
      })
  }

  private evict(): void {
    const active = this.active
    if (this.chunks.size <= this.max) return
    for (const key of this.chunks.keys()) {
      if (this.chunks.size <= this.max) break
      if (!active.has(key)) this.chunks.delete(key)
    }
  }
}
