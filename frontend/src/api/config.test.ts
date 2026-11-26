import { describe, expect, it } from 'vitest'
import { DEFAULT_API_BASE_URL, resolveConfig } from './config'

const A = '11111111-2222-4333-8444-555555555555'
const B = 'AAAAAAAA-2222-4333-8444-555555555555'

describe('resolveConfig', () => {
  it('?world= wins over VITE_WORLD_ID', () => {
    expect(resolveConfig(`?world=${A}`, { VITE_WORLD_ID: B })).toEqual({ source: 'rest', apiBaseUrl: DEFAULT_API_BASE_URL, worldId: A })
  })

  it('falls back to VITE_WORLD_ID and lowercases it', () => {
    expect(resolveConfig('', { VITE_WORLD_ID: B })).toMatchObject({ worldId: B.toLowerCase() })
    expect(resolveConfig('?world=', { VITE_WORLD_ID: A })).toMatchObject({ worldId: A })
  })

  it('missing world id -> guidance', () => {
    expect(resolveConfig('', {})).toEqual({ source: 'rest', apiBaseUrl: DEFAULT_API_BASE_URL, worldId: null, worldError: 'missing', raw: null })
  })

  it('invalid ?world= does not fall back to env', () => {
    expect(resolveConfig('?world=abc', { VITE_WORLD_ID: A })).toMatchObject({ worldId: null, worldError: 'invalid', raw: 'abc' })
    expect(resolveConfig('', { VITE_WORLD_ID: `${A}x` })).toMatchObject({ worldId: null, worldError: 'invalid' })
  })

  it('?source=mock selects mock and needs no world id', () => {
    expect(resolveConfig('?source=mock', {})).toEqual({ source: 'mock', apiBaseUrl: DEFAULT_API_BASE_URL })
    expect(resolveConfig('?source=rest', {})).toMatchObject({ source: 'rest' })
  })

  it('VITE_API_BASE_URL overrides the default', () => {
    expect(resolveConfig(`?world=${A}`, { VITE_API_BASE_URL: 'http://x:8000/api/v1' }).apiBaseUrl).toBe('http://x:8000/api/v1')
    expect(resolveConfig(`?world=${A}`, { VITE_API_BASE_URL: ' ' }).apiBaseUrl).toBe(DEFAULT_API_BASE_URL)
  })
})
