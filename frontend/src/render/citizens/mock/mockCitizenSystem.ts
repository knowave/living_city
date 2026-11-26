// temporary mock of Python engine rule (docs/02-domain/03-citizen.md §4.4); not permanent frontend domain logic.
// Mock-mode driver for CitizenSystem: wall-clock SimClock + MockEngine. Only reachable through dynamic import.
import { DEFAULT_SEED } from '../../map/generator'
import type { CityMap } from '../../map/types'
import { CitizenSystem } from '../CitizenSystem'
import { toMovementEvent } from '../mapper'
import { idlePosition, positionAt, type Point } from '../MovementSystem'
import { findPath } from '../pathFinder'
import { buildRoadGrid, entranceTile, type RoadGrid } from '../roadGrid'
import { SimClock, type Speed } from '../SimClock'
import { straightPolyline, toSidewalk } from '../sidewalk'
import type { MovementEvent } from '../types'
import { MockEngine, generateCitizens } from './mockEngine'

// Rebuilding (count change) = new instance: tick restarts at 0, pass the current speed.
export class MockCitizenSystem extends CitizenSystem {
  private readonly seed: number

  constructor(city: CityMap, seed: number, count: number, nowMs: number, speed: Speed = 1, grid: RoadGrid = buildRoadGrid(city)) {
    super(city, grid, new SimClock(nowMs, speed))
    this.seed = seed
    const initial = generateCitizens(city, grid, seed, count)
    this.load(initial, [])
    this.engine = new MockEngine(city, grid, seed, initial, {
      movement: (dto) => {
        const e = toMovementEvent(dto)
        const i = e ? this.store.index.get(e.citizenId) : undefined
        if (!e || i === undefined) return
        this.store.applyMovement(e)
        this.movement.invalidate(i)
        this.dropPath(i)
      },
      arrival: (id, buildingId) => {
        const i = this.store.index.get(id)
        if (i === undefined) return
        this.store.applyArrival(id, buildingId)
        this.movement.invalidate(i)
        this.dropPath(i)
      },
    })
  }

  // Independent expectation: a fresh MockEngine (same seed, this citizen only) advanced to floor(tick) and a fresh A* path.
  expectedFresh(id: string, tick: number): { x: number; z: number } | null {
    const i = this.store.index.get(id)
    if (i === undefined) return null
    let trip: MovementEvent | null = null
    let at = this.dtos[i].current_building_id
    const engine = new MockEngine(this.city, this.grid, this.seed, [this.dtos[i]], {
      movement: (d) => {
        trip = toMovementEvent(d)
      },
      arrival: (_, b) => {
        trip = null
        at = b
      },
    })
    engine.advanceTo(Math.floor(tick))
    const out: Point = { x: 0, z: 0, heading: 0 }
    const t = trip as MovementEvent | null
    if (t) {
      const from = entranceTile(this.grid, this.city.buildingById.get(t.fromBuildingId)!)
      const to = entranceTile(this.grid, this.city.buildingById.get(t.toBuildingId)!)
      const path = findPath(this.grid, from, to)
      positionAt(t, path ? toSidewalk(path) : straightPolyline(from, to), tick, out)
    } else {
      const b = at ? this.city.buildingById.get(at) : undefined
      if (!b) return null
      idlePosition(this.grid, b, i, out)
    }
    return { x: out.x, z: out.z }
  }
}

export const createMockCitizenSystem = (city: CityMap, count: number, nowMs: number, speed: Speed): MockCitizenSystem =>
  new MockCitizenSystem(city, DEFAULT_SEED, count, nowMs, speed)
