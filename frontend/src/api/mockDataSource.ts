// Mock implementation for dev/perf runs (?source=mock). Loaded only through a dynamic import (dataSource.ts).
import { buildRoadGrid } from '../render/citizens/roadGrid'
import { generateCitizens } from '../render/citizens/mock/mockEngine'
import { DEFAULT_SEED, generateWorld } from '../render/map/generator'
import { toCityMap } from '../render/map/mapper'
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from '../render/map/types'
import { ApiError, ClientErrorCode } from './client'
import type { DataSource } from './dataSource'
import { toSnapshot, type WorldSnapshot } from './snapshot'
import type { BuildingDTO, ChunkDTO, ChunkRange, CitizenReadDTO, CompanyDTO, PageDTO, PageParams } from './types'

const MAP_TILES = CHUNKS_PER_SIDE * CHUNK_SIZE

const notSupported = (what: string) =>
  Promise.reject(new ApiError(0, ClientErrorCode.NOT_SUPPORTED, `${what} is not available in mock mode`))
const notFound = (code: string, id: string) => Promise.reject(new ApiError(404, code, `${id} not found (mock)`))

export class MockDataSource implements DataSource {
  readonly kind = 'mock'
  readonly worldId: string
  private readonly chunks: ChunkDTO[]
  private readonly buildings: BuildingDTO[]
  private readonly citizens: CitizenReadDTO[]

  constructor(seed = DEFAULT_SEED, citizenCount = 100) {
    const world = generateWorld(seed)
    const city = toCityMap(world)
    this.worldId = city.worldId
    this.chunks = world.chunks
    this.buildings = world.buildings
    this.citizens = generateCitizens(city, buildRoadGrid(city), seed, citizenCount).map((c) => ({
      ...c,
      movement: null,
      employment: null,
    }))
  }

  getMapMeta() {
    return Promise.resolve({
      width: MAP_TILES,
      height: MAP_TILES,
      chunk_size: CHUNK_SIZE,
      chunks_x: CHUNKS_PER_SIDE,
      chunks_y: CHUNKS_PER_SIDE,
      tile_schema_version: 1,
      engine_area: { x: 0, y: 0, width: MAP_TILES, height: MAP_TILES },
    })
  }

  getChunks(r: ChunkRange) {
    return Promise.resolve(
      this.chunks.filter((c) => c.chunk_x >= r.x_min && c.chunk_x <= r.x_max && c.chunk_y >= r.y_min && c.chunk_y <= r.y_max),
    )
  }

  getView(): Promise<WorldSnapshot> {
    // Mock world state: tick 0, no events. Mock mode advances time with MockEngine, not through this snapshot.
    return Promise.resolve(
      toSnapshot(this.worldId, {
        as_of_tick: 0,
        event_cursor: 0,
        world: {
          world_id: this.worldId,
          status: 'INITIALIZED',
          current_tick: 0,
          speed: 1,
          event_cursor: 0,
          current_policy: {
            id: this.worldId,
            world_id: this.worldId,
            income_tax_rate: 1500,
            welfare_amount: 1_000_000,
            effective_tick: 0,
            version: 1,
          },
          runner: null,
        },
        citizens: [...this.citizens],
        buildings: [...this.buildings],
        companies: [],
      }),
    )
  }

  getBuilding(id: string) {
    const b = this.buildings.find((x) => x.id === id)
    return b ? Promise.resolve({ ...b, company_ids: [], household_count: 0 }) : notFound('BUILDING_NOT_FOUND', id)
  }

  getCitizen(id: string) {
    const c = this.citizens.find((x) => x.id === id)
    return c ? Promise.resolve({ ...c, as_of_tick: 0, event_cursor: 0 }) : notFound('CITIZEN_NOT_FOUND', id)
  }

  getCompanies(page: PageParams = {}): Promise<PageDTO<CompanyDTO>> {
    return Promise.resolve({ items: [], total: 0, limit: page.limit ?? 100, offset: page.offset ?? 0, as_of_tick: 0, event_cursor: 0 })
  }

  getCompany(id: string) {
    return notFound('COMPANY_NOT_FOUND', id)
  }

  getCompanyEmployees(id: string) {
    return notFound('COMPANY_NOT_FOUND', id)
  }

  getSummary() {
    return notSupported('summary')
  }
}
