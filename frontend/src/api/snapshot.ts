import type { WorldViewDTO } from './types'

// Immutable result of one GET /view, stored exactly as received (as_of_tick, event_cursor untouched).
export interface WorldSnapshot extends Readonly<Omit<WorldViewDTO, 'citizens' | 'buildings' | 'companies'>> {
  readonly worldId: string // the id the snapshot was requested for (== world.world_id)
  readonly citizens: readonly WorldViewDTO['citizens'][number][]
  readonly buildings: readonly WorldViewDTO['buildings'][number][]
  readonly companies: readonly WorldViewDTO['companies'][number][]
}

export function toSnapshot(worldId: string, view: WorldViewDTO): WorldSnapshot {
  Object.freeze(view.citizens)
  Object.freeze(view.buildings)
  Object.freeze(view.companies)
  return Object.freeze({ ...view, worldId })
}

// Phase 5 placeholder: events after snapshot.event_cursor will live here (SSE). Phase 4 = no-op.
export interface LiveState {
  readonly eventCursor: number // last applied event sequence; == snapshot.event_cursor while empty
}

export const emptyLiveState = (snapshot: WorldSnapshot): LiveState => Object.freeze({ eventCursor: snapshot.event_cursor })
