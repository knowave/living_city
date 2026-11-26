import type { ChunkSets } from '../chunks/visibility'
import type { CityMap } from '../map/types'
import { CitizenStore } from './CitizenStore'
import { MASK_SIZE, chunkMask, inMask } from './citizenVisibility'
import { toCitizen, toMovementEvent } from './mapper'
import { MovementSystem } from './MovementSystem'
import { DRAIN_BUDGET_MS, PathService } from './PathService'
import { buildRoadGrid, type RoadGrid } from './roadGrid'
import type { Speed } from './SimClock'
import type { CitizenReadDTO } from '../../api/types'
import { EmploymentStatus, type CitizenDTO, type MovementEvent } from './types'

export interface CitizenDebugInfo {
  moving: boolean
  pathReady: boolean
  approx: boolean // moving and drawn on the straight-line fallback
  tick: number
  slot: number | null
  rendered: { x: number; z: number } | null
  current: { x: number; z: number }
}

export interface CitizenPerf {
  simMs: number // mock engine (server stand-in), measured apart from render work
  moveMs: number // positions, visibility, compaction, path request/cancel
  pathMs: number // PathService.drain
  pathQueue: number
  pathMisses: number // visible moving citizens drawn on the fallback
}

const EMPTY_MASK = new Uint8Array(MASK_SIZE)

export interface TickClock {
  readonly speed: Speed
  tickAt(nowMs: number): number
  setSpeed(speed: Speed, nowMs: number): void
}

// REST mode: display time is the snapshot's as_of_tick; nothing advances locally.
class FixedClock implements TickClock {
  tick = 0
  readonly speed: Speed = 1
  tickAt(): number {
    return this.tick
  }
  setSpeed(): void {}
}

const quiet = () => {}

// Frame core: no React, no WebGL, no mock code. Mock mode = MockCitizenSystem (mock/), REST mode = replaceSnapshot().
export class CitizenSystem {
  store!: CitizenStore
  movement!: MovementSystem
  paths!: PathService
  slots!: Int32Array
  colorIdx!: Uint8Array // 0 EMPLOYED, 1 UNEMPLOYED, 2 other
  readonly clock: TickClock
  readonly grid: RoadGrid
  readonly perf: CitizenPerf = { simMs: 0, moveMs: 0, pathMs: 0, pathQueue: 0, pathMisses: 0 }
  visibleCount = 0
  lastTick = 0

  protected readonly city: CityMap
  protected dtos: readonly CitizenDTO[] = []
  protected engine: { advanceTo(tick: number): void } | null = null
  private requested!: Uint8Array // path request queued or resolved for the current trip
  private readonly visMask = new Uint8Array(MASK_SIZE)
  private readonly actMask = new Uint8Array(MASK_SIZE)
  private lastSets: ChunkSets | null = null

  constructor(city: CityMap, grid: RoadGrid = buildRoadGrid(city), clock: TickClock = new FixedClock()) {
    this.city = city
    this.grid = grid
    this.clock = clock
    this.load([], [])
  }

  // (Re)builds all per-citizen state. trips[i] = trip in progress at the current tick, or null (idle at current_building_id).
  protected load(dtos: readonly CitizenDTO[], trips: readonly (MovementEvent | null)[]): void {
    this.dtos = dtos
    const n = dtos.length
    this.store = new CitizenStore(dtos.map((d) => toCitizen(d, quiet)))
    trips.forEach((e) => e && this.store.applyMovement(e))
    this.movement = new MovementSystem(this.city, this.grid, this.store)
    this.paths = new PathService(this.grid, this.city)
    const movement = this.movement
    this.paths.onResolved = (i, p) => {
      movement.polyOf[i] = p
    }
    this.slots = new Int32Array(n)
    this.requested = new Uint8Array(n)
    this.visibleCount = 0
    this.colorIdx = Uint8Array.from(this.store.citizens, (c) =>
      c.employmentStatus === EmploymentStatus.EMPLOYED ? 0 : c.employmentStatus === EmploymentStatus.UNEMPLOYED ? 1 : 2,
    )
  }

  // Atomic in-place swap of all citizen data from one /view snapshot (no GPU resources touched).
  replaceSnapshot(s: { as_of_tick: number; citizens: readonly CitizenReadDTO[] }): void {
    if (!(this.clock instanceof FixedClock)) throw new Error('replaceSnapshot is REST-mode only')
    this.clock.tick = s.as_of_tick
    this.lastTick = s.as_of_tick
    this.load(
      s.citizens,
      s.citizens.map((c) => (c.current_activity === 'MOVING' && c.movement ? toMovementEvent({ citizen_id: c.id, ...c.movement }) : null)),
    )
  }

  get total(): number {
    return this.store.citizens.length
  }

  get speed(): Speed {
    return this.clock.speed
  }

  setSpeed(speed: Speed, nowMs: number): void {
    this.clock.setSpeed(speed, nowMs)
  }

  // sets null (no view yet / unmounted chunks) -> nothing drawn, pending path requests cancelled
  frame(nowMs: number, sets: ChunkSets | null): void {
    const t0 = performance.now()
    const tick = this.clock.tickAt(nowMs)
    this.lastTick = tick
    this.engine?.advanceTo(Math.floor(tick))
    const t1 = performance.now()

    if (sets !== this.lastSets) {
      this.lastSets = sets
      if (sets) {
        chunkMask(sets.visible, this.visMask)
        chunkMask(sets.active, this.actMask)
      }
    }
    const vis = sets ? this.visMask : EMPTY_MASK
    const act = sets ? this.actMask : EMPTY_MASK
    const mv = this.movement
    const moving = this.store.moving
    let count = 0
    let misses = 0
    for (let i = 0; i < this.slots.length; i++) {
      mv.coarse(i, tick)
      // shortcut: a path can stray from the straight line by more than the 1-chunk active ring; such citizens pop in late
      if (inMask(act, mv.x[i], mv.z[i])) mv.refine(i, tick)
      const visible = inMask(vis, mv.x[i], mv.z[i])
      if (visible) {
        this.slots[count++] = i
        if (mv.approx[i]) {
          misses++
          if (!this.requested[i]) {
            const e = moving[i]!
            this.requested[i] = 1
            this.paths.request(i, e.fromBuildingId, e.toBuildingId)
          }
        }
      } else if (this.requested[i] && !mv.polyOf[i]) {
        this.dropPath(i)
      }
    }
    this.visibleCount = count
    const t2 = performance.now()
    this.paths.drain(DRAIN_BUDGET_MS)
    const t3 = performance.now()
    this.perf.simMs = t1 - t0
    this.perf.moveMs = t2 - t1
    this.perf.pathMs = t3 - t2
    this.perf.pathQueue = this.paths.stats.queued
    this.perf.pathMisses = misses
  }

  info(id: string): CitizenDebugInfo | null {
    const i = this.store.index.get(id)
    if (i === undefined) return null
    const mv = this.movement
    mv.place(i, this.lastTick)
    let slot: number | null = null
    for (let k = 0; k < this.visibleCount; k++) if (this.slots[k] === i) slot = k
    const current = { x: mv.x[i], z: mv.z[i] }
    return {
      moving: this.store.moving[i] !== null,
      pathReady: mv.polyOf[i] !== null,
      approx: mv.approx[i] === 1,
      tick: this.lastTick,
      slot,
      rendered: slot === null ? null : current,
      current,
    }
  }

  // mock mode overrides (debug hook); REST has no independent expectation
  expectedFresh(_id: string, _tick: number): { x: number; z: number } | null {
    return null
  }

  protected dropPath(i: number): void {
    if (!this.requested[i]) return
    this.requested[i] = 0
    this.paths.cancel(i)
  }
}
