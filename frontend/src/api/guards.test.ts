import { describe, expect, it } from 'vitest'
import citySchema from '../../../backend/app/schemas/city.py?raw'
import { building, chunk, citizen, company, summary, view } from './fixtures.test-util'
import {
  buildingDetailGuard,
  buildingFields,
  chunkFields,
  chunkListGuard,
  citizenFields,
  companyFields,
  citizenDetailGuard,
  citizenPageGuard,
  companyDetailGuard,
  companyPageGuard,
  mapMetaGuard,
  summaryGuard,
  worldStateGuard,
  worldViewGuard,
  type Check,
} from './guards'

const ok = (g: Check, v: unknown) => expect(g(v, '$')).toBeNull()
const bad = (g: Check, v: unknown, msg: string) => expect(g(v, '$')).toBe(msg)
const page = <T>(items: T[]) => ({ items, total: items.length, limit: 100, offset: 0, as_of_tick: 10, event_cursor: 1050 })

describe('guards: valid payloads', () => {
  it('accepts every response shape', () => {
    ok(mapMetaGuard, {
      width: 512,
      height: 512,
      chunk_size: 32,
      chunks_x: 16,
      chunks_y: 16,
      tile_schema_version: 1,
      engine_area: { x: 0, y: 0, width: 128, height: 128 },
    })
    ok(chunkListGuard, [chunk()])
    ok(chunkListGuard, [])
    ok(buildingDetailGuard, { ...building(), company_ids: [company().id], household_count: 3 })
    ok(citizenDetailGuard, { ...citizen(), as_of_tick: 10, event_cursor: 1050 })
    ok(citizenDetailGuard, { ...citizen(), movement: null, employment: null, cash_balance: null, as_of_tick: 1, event_cursor: 0 })
    ok(companyDetailGuard, { ...company(), active_employees: 1, as_of_tick: 10, event_cursor: 1050 })
    ok(companyPageGuard, page([company()]))
    ok(citizenPageGuard, page([]))
    ok(worldViewGuard, view())
    ok(worldStateGuard, { ...view().world, runner: null })
    ok(summaryGuard, summary())
  })

  it('ignores extra keys from a newer backend', () => {
    ok(worldViewGuard, { ...view(), extra: 1 })
  })
})

describe('guards: invalid payloads', () => {
  it('rejects non-objects', () => {
    bad(worldViewGuard, null, '$: expected object')
    bad(chunkListGuard, {}, '$: expected array')
  })

  it('reports the path of the first problem', () => {
    const v = view()
    v.citizens[0].movement!.start_tick = 9.5
    bad(worldViewGuard, v, '$.citizens[0].movement.start_tick: expected integer')
  })

  it('rejects missing keys', () => {
    const { event_cursor: _, ...rest } = view()
    bad(worldViewGuard, rest, '$.event_cursor: missing')
    const { movement: __, ...c } = citizen()
    bad(citizenPageGuard, page([c]), '$.items[0].movement: missing')
  })

  it('rejects wrong types and nulls on non-nullable fields', () => {
    bad(buildingDetailGuard, { ...building(), company_ids: [1], household_count: 0 }, '$.company_ids[0]: expected string')
    bad(citizenDetailGuard, { ...citizen(), name: null, as_of_tick: 0, event_cursor: 0 }, '$.name: expected string')
    bad(chunkListGuard, [{ ...chunk(), road_tiles: [0, '1'] }], '$[0].road_tiles[1]: expected integer')
    bad(citizenPageGuard, page([{ ...citizen(), skills: [] }]), '$.items[0].skills: expected object')
  })

  it('rejects unknown enum values', () => {
    bad(companyPageGuard, page([{ ...company(), status: 'GONE' }]), '$.items[0].status: expected one of ACTIVE|DISTRESSED|BANKRUPT|CLOSED')
    bad(worldStateGuard, { ...view().world, status: 'running' }, '$.status: expected one of INITIALIZED|RUNNING|PAUSED|FAILED|ARCHIVED')
  })

  it('requires metric_value as a decimal string', () => {
    const s = summary()
    ;(s.latest_metrics[0] as { metric_value: unknown }).metric_value = 100
    bad(summaryGuard, s, '$.latest_metrics[0].metric_value: expected decimal string')
  })

  it('rejects NaN for float fields', () => {
    bad(summaryGuard, { ...summary(), unemployment_rate: Number.NaN }, '$.unemployment_rate: expected number')
  })
})

describe('guard keys match backend schemas', () => {
  const fieldsOf = (cls: string) => {
    const block = citySchema.split(`class ${cls}(`)[1].split(/^class /m)[0]
    return new Set([...block.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]).filter((f) => f !== 'model_config'))
  }
  it.each([
    ['ChunkRead', chunkFields],
    ['BuildingRead', buildingFields],
    ['CitizenRead', citizenFields],
    ['CompanyRead', companyFields],
  ])('%s', (cls, fields) => {
    expect(new Set(Object.keys(fields))).toEqual(fieldsOf(cls))
  })
})
