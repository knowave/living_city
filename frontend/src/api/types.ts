// DTOs mirroring backend/app/schemas/{city,world,enums}.py exactly (snake_case, wire format).
import type { BuildingDTO, ChunkDTO } from '../render/map/types'
import type { CitizenDTO } from '../render/citizens/types'

export type { BuildingDTO, ChunkDTO, CitizenDTO }

export const WORLD_STATUSES = ['INITIALIZED', 'RUNNING', 'PAUSED', 'FAILED', 'ARCHIVED'] as const
export type WorldStatus = (typeof WORLD_STATUSES)[number]

export const COMPANY_STATUSES = ['ACTIVE', 'DISTRESSED', 'BANKRUPT', 'CLOSED'] as const
export type CompanyStatus = (typeof COMPANY_STATUSES)[number]

export const RUNNER_STATES = ['running', 'retrying', 'stopped'] as const
export type RunnerState = (typeof RUNNER_STATES)[number]

export interface PageDTO<T> {
  items: T[]
  total: number
  limit: number
  offset: number
  as_of_tick: number
  event_cursor: number
}

export interface EngineAreaDTO {
  x: number
  y: number
  width: number
  height: number
}

export interface MapMetaDTO {
  width: number
  height: number
  chunk_size: number
  chunks_x: number
  chunks_y: number
  tile_schema_version: number
  engine_area: EngineAreaDTO
}

export interface BuildingDetailDTO extends BuildingDTO {
  company_ids: string[]
  household_count: number
}

// backend MovementRead: frontend MovementEventDTO minus citizen_id
export interface MovementDTO {
  from_building_id: string
  to_building_id: string
  start_tick: number
  arrival_tick: number
}

export interface EmploymentDTO {
  company_id: string
  salary: number
  hired_tick: number
}

// backend CitizenRead = render CitizenDTO + movement + employment
export interface CitizenReadDTO extends CitizenDTO {
  movement: MovementDTO | null // only while current_activity == "MOVING"
  employment: EmploymentDTO | null
}

export interface CitizenDetailDTO extends CitizenReadDTO {
  as_of_tick: number
  event_cursor: number
}

export interface CompanyDTO {
  id: string
  world_id: string
  name: string
  industry: string
  building_id: string | null
  employee_capacity: number
  employee_count: number
  base_wage: number
  operating_cost: number
  status: CompanyStatus
  cash_balance: number | null
}

export interface CompanyDetailDTO extends CompanyDTO {
  active_employees: number
  as_of_tick: number
  event_cursor: number
}

export interface PolicyDTO {
  id: string
  world_id: string
  income_tax_rate: number // basis points
  welfare_amount: number
  effective_tick: number
  version: number
}

export interface RunnerStatusDTO {
  state: RunnerState
  consecutive_failures: number
  last_error: string | null
  last_compute_ms: number | null
  last_persist_ms: number | null
  last_tick: number | null
}

export interface WorldStateDTO {
  world_id: string
  status: WorldStatus
  current_tick: number
  speed: number
  event_cursor: number
  current_policy: PolicyDTO
  runner: RunnerStatusDTO | null
}

export interface WorldViewDTO {
  as_of_tick: number
  event_cursor: number
  world: WorldStateDTO
  citizens: CitizenReadDTO[]
  buildings: BuildingDTO[]
  companies: CompanyDTO[]
}

export interface CompanyCountsDTO {
  active: number
  distressed: number
  bankrupt: number
}

export interface MetricDTO {
  tick: number
  metric_code: string
  metric_value: string // backend Decimal, serialized by pydantic as a decimal string
  unit: string
  period: string
  definition_version: number
}

export interface SummaryDTO {
  as_of_tick: number
  event_cursor: number
  population: number
  employed: number
  unemployment_rate: number
  companies: CompanyCountsDTO
  government_treasury: number
  city_internal_money: number
  latest_metrics: MetricDTO[]
}

// inclusive chunk coordinates (backend ChunkRangeQuery)
export interface ChunkRange {
  x_min: number
  x_max: number
  y_min: number
  y_max: number
}

export interface PageParams {
  limit?: number // backend 1..500, default 100
  offset?: number
}
