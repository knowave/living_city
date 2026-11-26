import { describe, expect, it } from 'vitest'
import type { CitizenReadDTO } from '../../api/types'
import type { ChunkSets } from '../chunks/visibility'
import { DEFAULT_SEED, generateWorld } from '../map/generator'
import { toCityMap } from '../map/mapper'
import { chunkKey } from '../map/tiles'
import { CHUNKS_PER_SIDE, type ChunkKey } from '../map/types'
import { CitizenSystem } from './CitizenSystem'
import { findPath } from './pathFinder'
import { buildRoadGrid, entranceTile } from './roadGrid'
import { idlePosition, positionAt, type Point } from './MovementSystem'
import { straightPolyline, toSidewalk } from './sidewalk'

const city = toCityMap(generateWorld(DEFAULT_SEED), () => {})
const grid = buildRoadGrid(city)
const ALL: ChunkKey[] = []
for (let x = 0; x < CHUNKS_PER_SIDE; x++) for (let z = 0; z < CHUNKS_PER_SIDE; z++) ALL.push(chunkKey(x, z))
const sets: ChunkSets = { visible: new Set(ALL), active: new Set(ALL), center: [0, 0] }
const [a, b] = [...city.buildingById.values()].filter((x) => entranceTile(grid, x) >= 0)

const cit = (id: string, over: Partial<CitizenReadDTO> = {}): CitizenReadDTO => ({
  id, world_id: 'w', household_id: null, name: id, age: 30, home_building_id: a.id, current_building_id: a.id,
  employment_status: 'EMPLOYED', employer_id: null, happiness: 50, health: 50, skills: {}, risk_tolerance: 0.5,
  consumption_preference: 0.5, current_activity: 'AT_HOME', current_destination: null, arrival_tick: null,
  cash_balance: 0, movement: null, employment: null, ...over,
})
const mover = cit('m', {
  current_activity: 'MOVING', current_destination: b.id, arrival_tick: 20,
  movement: { from_building_id: a.id, to_building_id: b.id, start_tick: 10, arrival_tick: 20 },
})
const snap = (tick: number, citizens: CitizenReadDTO[]) => ({ as_of_tick: tick, citizens })

describe('CitizenSystem REST snapshot', () => {
  it('idles non-MOVING backend activities at the building entrance, no warnings', () => {
    const warn: unknown[] = []
    const orig = console.warn
    console.warn = (...x) => void warn.push(x)
    try {
      const s = new CitizenSystem(city, grid)
      s.replaceSnapshot(snap(5, [cit('h'), cit('w', { current_activity: 'WORKING' }), cit('s', { current_activity: 'SHOPPING' })]))
      s.frame(0, sets)
      const exp: Point = { x: 0, z: 0, heading: 0 }
      idlePosition(grid, a, 0, exp)
      expect(s.movement.x[0]).toBeCloseTo(exp.x)
      expect(s.movement.z[0]).toBeCloseTo(exp.z)
      expect(s.store.moving.every((m) => m === null)).toBe(true)
      expect(s.visibleCount).toBe(3)
      expect(warn).toEqual([])
    } finally {
      console.warn = orig
    }
  })

  it('places a MOVING citizen at the path fraction for as_of_tick and never self-moves', () => {
    const s = new CitizenSystem(city, grid)
    s.replaceSnapshot(snap(15, [mover]))
    const from = entranceTile(grid, a)
    const to = entranceTile(grid, b)
    const path = findPath(grid, from, to)
    const want: Point = { x: 0, z: 0, heading: 0 }
    positionAt(s.store.moving[0]!, path ? toSidewalk(path) : straightPolyline(from, to), 15, want) // fraction 0.5
    for (let k = 0; k < 400 && (k === 0 || s.perf.pathQueue > 0 || s.perf.pathMisses > 0); k++) s.frame(0, sets)
    expect(s.movement.x[0]).toBeCloseTo(want.x, 3)
    expect(s.movement.z[0]).toBeCloseTo(want.z, 3)
    s.frame(1e9, sets) // wall time passes: same place
    expect(s.lastTick).toBe(15)
    expect(s.movement.x[0]).toBeCloseTo(want.x, 3)
  })

  it('MOVING without movement falls back to idle; swap replaces data in place', () => {
    const s = new CitizenSystem(city, grid)
    s.replaceSnapshot(snap(15, [mover]))
    expect(s.store.moving[0]).not.toBeNull()
    s.replaceSnapshot(snap(16, [cit('x', { current_activity: 'MOVING' }), cit('y')]))
    expect(s.total).toBe(2)
    expect(s.store.moving).toEqual([null, null])
    expect(s.store.index.get('m')).toBeUndefined()
    expect(s.lastTick).toBe(16)
  })
})
