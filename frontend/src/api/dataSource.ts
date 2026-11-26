import { createApiClient } from './client'
import type { AppConfig } from './config'
import { RestDataSource } from './restDataSource'
import type { WorldSnapshot } from './snapshot'
import type {
  BuildingDetailDTO,
  ChunkDTO,
  ChunkRange,
  CitizenDetailDTO,
  CitizenReadDTO,
  CompanyDTO,
  CompanyDetailDTO,
  MapMetaDTO,
  PageDTO,
  PageParams,
  SummaryDTO,
} from './types'

// Every method rejects with ApiError, or with an AbortError when `signal` aborts (see client.ts).
export interface DataSource {
  readonly kind: 'mock' | 'rest'
  readonly worldId: string
  getMapMeta(signal?: AbortSignal): Promise<MapMetaDTO>
  getChunks(range: ChunkRange, signal?: AbortSignal): Promise<ChunkDTO[]>
  getView(signal?: AbortSignal): Promise<WorldSnapshot>
  getBuilding(id: string, signal?: AbortSignal): Promise<BuildingDetailDTO>
  getCitizen(id: string, signal?: AbortSignal): Promise<CitizenDetailDTO>
  getCompanies(page?: PageParams, signal?: AbortSignal): Promise<PageDTO<CompanyDTO>>
  getCompany(id: string, signal?: AbortSignal): Promise<CompanyDetailDTO>
  getCompanyEmployees(id: string, page?: PageParams, signal?: AbortSignal): Promise<PageDTO<CitizenReadDTO>>
  getSummary(signal?: AbortSignal): Promise<SummaryDTO>
}

// Mock is loaded with a dynamic import so REST mode never pulls the mock generator/engine at runtime.
export async function createDataSource(config: Exclude<AppConfig, { worldId: null }>): Promise<DataSource> {
  if (config.source === 'mock') {
    const { MockDataSource } = await import('./mockDataSource')
    return new MockDataSource()
  }
  return new RestDataSource(createApiClient(config.apiBaseUrl), config.worldId)
}
