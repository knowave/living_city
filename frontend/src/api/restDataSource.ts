// REST implementation. Must not import mock generator/engine modules (enforced by restDataSource.test.ts).
import { ApiError, ClientErrorCode, type ApiClient } from './client'
import type { DataSource } from './dataSource'
import {
  buildingDetailGuard,
  chunkListGuard,
  citizenDetailGuard,
  citizenPageGuard,
  companyDetailGuard,
  companyPageGuard,
  mapMetaGuard,
  summaryGuard,
  worldViewGuard,
} from './guards'
import { toSnapshot, type WorldSnapshot } from './snapshot'
import type { ChunkRange, PageParams } from './types'

export class RestDataSource implements DataSource {
  readonly kind = 'rest'
  readonly worldId: string
  private readonly api: ApiClient
  private readonly base: string

  constructor(api: ApiClient, worldId: string) {
    this.api = api
    this.worldId = worldId
    this.base = `/worlds/${encodeURIComponent(worldId)}`
  }

  getMapMeta(signal?: AbortSignal) {
    return this.api.get(`${this.base}/map`, mapMetaGuard, { signal })
  }

  getChunks(range: ChunkRange, signal?: AbortSignal) {
    return this.api.get(`${this.base}/chunks`, chunkListGuard, { query: { ...range }, signal })
  }

  async getView(signal?: AbortSignal): Promise<WorldSnapshot> {
    const view = await this.api.get(`${this.base}/view`, worldViewGuard, { signal })
    if (view.world.world_id !== this.worldId) {
      throw new ApiError(200, ClientErrorCode.INVALID_RESPONSE, `GET /view: world_id ${view.world.world_id} != ${this.worldId}`)
    }
    return toSnapshot(this.worldId, view)
  }

  getBuilding(id: string, signal?: AbortSignal) {
    return this.api.get(`${this.base}/buildings/${encodeURIComponent(id)}`, buildingDetailGuard, { signal })
  }

  getCitizen(id: string, signal?: AbortSignal) {
    return this.api.get(`${this.base}/citizens/${encodeURIComponent(id)}`, citizenDetailGuard, { signal })
  }

  getCompanies(page: PageParams = {}, signal?: AbortSignal) {
    return this.api.get(`${this.base}/companies`, companyPageGuard, { query: { ...page }, signal })
  }

  getCompany(id: string, signal?: AbortSignal) {
    return this.api.get(`${this.base}/companies/${encodeURIComponent(id)}`, companyDetailGuard, { signal })
  }

  getCompanyEmployees(id: string, page: PageParams = {}, signal?: AbortSignal) {
    return this.api.get(`${this.base}/companies/${encodeURIComponent(id)}/employees`, citizenPageGuard, {
      query: { ...page },
      signal,
    })
  }

  getSummary(signal?: AbortSignal) {
    return this.api.get(`${this.base}/summary`, summaryGuard, { signal })
  }
}
