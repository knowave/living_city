export const DEFAULT_API_BASE_URL = '/api/v1'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (s: string): boolean => UUID_RE.test(s)

export type AppConfig =
  | { source: 'mock'; apiBaseUrl: string }
  | { source: 'rest'; apiBaseUrl: string; worldId: string }
  // REST without a usable world id: show the guidance screen (raw = the rejected value)
  | { source: 'rest'; apiBaseUrl: string; worldId: null; worldError: 'missing' | 'invalid'; raw: string | null }

export interface ConfigEnv {
  VITE_WORLD_ID?: string
  VITE_API_BASE_URL?: string
}

// ?source=mock -> Mock; world id: ?world= > VITE_WORLD_ID (a present-but-invalid ?world= does not fall back).
export function resolveConfig(search: string, env: ConfigEnv): AppConfig {
  const params = new URLSearchParams(search)
  const apiBaseUrl = env.VITE_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL
  if (params.get('source') === 'mock') return { source: 'mock', apiBaseUrl }
  const raw = params.get('world')?.trim() || env.VITE_WORLD_ID?.trim() || null
  if (raw === null) return { source: 'rest', apiBaseUrl, worldId: null, worldError: 'missing', raw }
  if (!isUuid(raw)) return { source: 'rest', apiBaseUrl, worldId: null, worldError: 'invalid', raw }
  return { source: 'rest', apiBaseUrl, worldId: raw.toLowerCase() }
}

export const loadConfig = (): AppConfig => resolveConfig(location.search, import.meta.env as ConfigEnv)
