// Test-only payloads shaped like real backend responses.
import type { BuildingDTO, ChunkDTO, CitizenReadDTO, CompanyDTO, SummaryDTO, WorldViewDTO } from './types'

export const WORLD = '11111111-2222-4333-8444-555555555555'
const B1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const B2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const CO = 'cccccccc-0000-4000-8000-000000000001'

export const building = (): BuildingDTO => ({
  id: B1,
  world_id: WORLD,
  type: 'RESIDENTIAL',
  tile_x: 3,
  tile_y: 4,
  width: 2,
  height: 2,
  capacity: 8,
  occupied_capacity: 2,
  status: 'ACTIVE',
})

export const chunk = (): ChunkDTO => ({
  id: 'dddddddd-0000-4000-8000-000000000001',
  world_id: WORLD,
  chunk_x: 0,
  chunk_y: 0,
  chunk_size: 32,
  terrain_tiles: Array(1024).fill(0),
  road_tiles: Array(1024).fill(0),
  schema_version: 1,
  revision: 0,
})

export const citizen = (): CitizenReadDTO => ({
  id: 'eeeeeeee-0000-4000-8000-000000000001',
  world_id: WORLD,
  household_id: null,
  name: 'Kim',
  age: 30,
  home_building_id: B1,
  current_building_id: null,
  employment_status: 'EMPLOYED',
  employer_id: CO,
  happiness: 70,
  health: 80,
  skills: { craft: 3 },
  risk_tolerance: 0.4,
  consumption_preference: 0.6,
  current_activity: 'MOVING',
  current_destination: B2,
  arrival_tick: 12,
  cash_balance: 150000,
  movement: { from_building_id: B1, to_building_id: B2, start_tick: 9, arrival_tick: 12 },
  employment: { company_id: CO, salary: 3000000, hired_tick: 0 },
})

export const company = (): CompanyDTO => ({
  id: CO,
  world_id: WORLD,
  name: 'Acme',
  industry: 'RETAIL',
  building_id: B2,
  employee_capacity: 10,
  employee_count: 1,
  base_wage: 3000000,
  operating_cost: 100000,
  status: 'ACTIVE',
  cash_balance: 5000000,
})

export const view = (): WorldViewDTO => ({
  as_of_tick: 10,
  event_cursor: 1050,
  world: {
    world_id: WORLD,
    status: 'RUNNING',
    current_tick: 10,
    speed: 4,
    event_cursor: 1050,
    current_policy: {
      id: 'ffffffff-0000-4000-8000-000000000001',
      world_id: WORLD,
      income_tax_rate: 1500,
      welfare_amount: 1000000,
      effective_tick: 0,
      version: 1,
    },
    runner: {
      state: 'running',
      consecutive_failures: 0,
      last_error: null,
      last_compute_ms: 3.5,
      last_persist_ms: null,
      last_tick: 10,
    },
  },
  citizens: [citizen()],
  buildings: [building()],
  companies: [company()],
})

export const summary = (): SummaryDTO => ({
  as_of_tick: 10,
  event_cursor: 1050,
  population: 100,
  employed: 80,
  unemployment_rate: 0.2,
  companies: { active: 5, distressed: 1, bankrupt: 0 },
  government_treasury: 1000,
  city_internal_money: 999000,
  latest_metrics: [
    { tick: 10, metric_code: 'POPULATION', metric_value: '100.0000', unit: 'COUNT', period: 'HOURLY', definition_version: 1 },
  ],
})
