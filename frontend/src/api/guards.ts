// Hand-written runtime guards for every REST response (trust boundary, no validation library).
// A check returns null when valid, else "<path>: <reason>". Extra keys are ignored; listed keys are required.
import {
  COMPANY_STATUSES,
  RUNNER_STATES,
  WORLD_STATUSES,
  type BuildingDTO,
  type BuildingDetailDTO,
  type ChunkDTO,
  type CitizenDetailDTO,
  type CitizenReadDTO,
  type CompanyDTO,
  type CompanyDetailDTO,
  type EmploymentDTO,
  type EngineAreaDTO,
  type MapMetaDTO,
  type MetricDTO,
  type MovementDTO,
  type PageDTO,
  type PolicyDTO,
  type RunnerStatusDTO,
  type SummaryDTO,
  type WorldStateDTO,
  type WorldViewDTO,
} from './types'

export type Check = (v: unknown, path: string) => string | null
// phantom T ties a check to the DTO it validates
export type Guard<T> = Check & { readonly __type?: T }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const str: Check = (v, p) => (typeof v === 'string' ? null : `${p}: expected string`)
const int: Check = (v, p) => (Number.isInteger(v) ? null : `${p}: expected integer`)
const num: Check = (v, p) => (typeof v === 'number' && Number.isFinite(v) ? null : `${p}: expected number`)
const decimalStr: Check = (v, p) =>
  typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? null : `${p}: expected decimal string`
const record: Check = (v, p) => (isObj(v) ? null : `${p}: expected object`)
const oneOf =
  (values: readonly string[]): Check =>
  (v, p) =>
    typeof v === 'string' && values.includes(v) ? null : `${p}: expected one of ${values.join('|')}`
const nullable =
  (c: Check): Check =>
  (v, p) =>
    v === null ? null : c(v, p)
const intArray: Check = (v, p) => {
  if (!Array.isArray(v)) return `${p}: expected array`
  const i = v.findIndex((x) => !Number.isInteger(x))
  return i < 0 ? null : `${p}[${i}]: expected integer`
}
const arrayOf =
  (c: Check): Check =>
  (v, p) => {
    if (!Array.isArray(v)) return `${p}: expected array`
    for (let i = 0; i < v.length; i++) {
      const e = c(v[i], `${p}[${i}]`)
      if (e) return e
    }
    return null
  }
// `satisfies Record<keyof T, Check>` keeps the key list identical to the DTO (no missing, no invented keys)
const shape =
  <T>(fields: Record<keyof T, Check>): Guard<T> =>
  (v, p) => {
    if (!isObj(v)) return `${p}: expected object`
    for (const k in fields) {
      if (!(k in v)) return `${p}.${k}: missing`
      const e = fields[k](v[k], `${p}.${k}`)
      if (e) return e
    }
    return null
  }

const engineArea = shape<EngineAreaDTO>({ x: int, y: int, width: int, height: int })

export const mapMetaGuard = shape<MapMetaDTO>({
  width: int,
  height: int,
  chunk_size: int,
  chunks_x: int,
  chunks_y: int,
  tile_schema_version: int,
  engine_area: engineArea,
})

export const chunkFields = {
  id: str,
  world_id: str,
  chunk_x: int,
  chunk_y: int,
  chunk_size: int,
  terrain_tiles: intArray,
  road_tiles: intArray,
  schema_version: int,
  revision: int,
} satisfies Record<keyof ChunkDTO, Check>
export const chunkGuard = shape<ChunkDTO>(chunkFields)
export const chunkListGuard: Guard<ChunkDTO[]> = arrayOf(chunkGuard)

export const buildingFields = {
  id: str,
  world_id: str,
  type: str,
  tile_x: int,
  tile_y: int,
  width: int,
  height: int,
  capacity: int,
  occupied_capacity: int,
  status: str,
} satisfies Record<keyof BuildingDTO, Check>
export const buildingGuard = shape<BuildingDTO>(buildingFields)
export const buildingDetailGuard = shape<BuildingDetailDTO>({
  ...buildingFields,
  company_ids: arrayOf(str),
  household_count: int,
})

const movementGuard = shape<MovementDTO>({ from_building_id: str, to_building_id: str, start_tick: int, arrival_tick: int })
const employmentGuard = shape<EmploymentDTO>({ company_id: str, salary: int, hired_tick: int })

export const citizenFields = {
  id: str,
  world_id: str,
  household_id: nullable(str),
  name: str,
  age: int,
  home_building_id: nullable(str),
  current_building_id: nullable(str),
  employment_status: str,
  employer_id: nullable(str),
  happiness: int,
  health: int,
  skills: record,
  risk_tolerance: num,
  consumption_preference: num,
  current_activity: str,
  current_destination: nullable(str),
  arrival_tick: nullable(int),
  cash_balance: nullable(int),
  movement: nullable(movementGuard),
  employment: nullable(employmentGuard),
} satisfies Record<keyof CitizenReadDTO, Check>
export const citizenGuard = shape<CitizenReadDTO>(citizenFields)
export const citizenDetailGuard = shape<CitizenDetailDTO>({ ...citizenFields, as_of_tick: int, event_cursor: int })

export const companyFields = {
  id: str,
  world_id: str,
  name: str,
  industry: str,
  building_id: nullable(str),
  employee_capacity: int,
  employee_count: int,
  base_wage: int,
  operating_cost: int,
  status: oneOf(COMPANY_STATUSES),
  cash_balance: nullable(int),
} satisfies Record<keyof CompanyDTO, Check>
export const companyGuard = shape<CompanyDTO>(companyFields)
export const companyDetailGuard = shape<CompanyDetailDTO>({
  ...companyFields,
  active_employees: int,
  as_of_tick: int,
  event_cursor: int,
})

export const pageGuard = <T>(item: Guard<T>): Guard<PageDTO<T>> =>
  shape<PageDTO<T>>({ items: arrayOf(item), total: int, limit: int, offset: int, as_of_tick: int, event_cursor: int })
export const companyPageGuard = pageGuard(companyGuard)
export const citizenPageGuard = pageGuard(citizenGuard)

const policyGuard = shape<PolicyDTO>({
  id: str,
  world_id: str,
  income_tax_rate: int,
  welfare_amount: int,
  effective_tick: int,
  version: int,
})
const runnerGuard = shape<RunnerStatusDTO>({
  state: oneOf(RUNNER_STATES),
  consecutive_failures: int,
  last_error: nullable(str),
  last_compute_ms: nullable(num),
  last_persist_ms: nullable(num),
  last_tick: nullable(int),
})
export const worldStateGuard = shape<WorldStateDTO>({
  world_id: str,
  status: oneOf(WORLD_STATUSES),
  current_tick: int,
  speed: int,
  event_cursor: int,
  current_policy: policyGuard,
  runner: nullable(runnerGuard),
})

export const worldViewGuard = shape<WorldViewDTO>({
  as_of_tick: int,
  event_cursor: int,
  world: worldStateGuard,
  citizens: arrayOf(citizenGuard),
  buildings: arrayOf(buildingGuard),
  companies: arrayOf(companyGuard),
})

const metricGuard = shape<MetricDTO>({
  tick: int,
  metric_code: str,
  metric_value: decimalStr,
  unit: str,
  period: str,
  definition_version: int,
})
export const summaryGuard = shape<SummaryDTO>({
  as_of_tick: int,
  event_cursor: int,
  population: int,
  employed: int,
  unemployment_rate: num,
  companies: shape({ active: int, distressed: int, bankrupt: int }),
  government_treasury: int,
  city_internal_money: int,
  latest_metrics: arrayOf(metricGuard),
})
