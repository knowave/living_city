import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../api/client'
import type { AppConfig } from '../api/config'
import { createDataSource } from '../api/dataSource'
import type { Selection } from '../render/citizens/types'
import { RestCityScene } from '../render/RestCityScene'
import { SidePanel } from './SidePanel'
import { StatusBar } from './StatusBar'
import { WorldGuidance } from './WorldGuidance'

type RestConfig = Extract<AppConfig, { source: 'rest'; worldId: string }>

const errText = (e: unknown) => (e instanceof ApiError ? `${e.code}: ${e.message}` : String(e))

// Mounted with key=worldId: a world change drops all state and (via query unmount) aborts in-flight requests.
export function RestWorld({ config }: { config: RestConfig }) {
  const queryClient = useQueryClient()
  const { worldId } = config
  const dsQ = useQuery({
    queryKey: ['ds', worldId],
    queryFn: () => createDataSource(config),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
  const ds = dsQ.data
  const viewQ = useQuery({
    queryKey: ['view', worldId],
    queryFn: ({ signal }) => ds!.getView(signal),
    enabled: ds !== undefined,
    staleTime: Infinity, // no polling: only the refresh button refetches
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    structuralSharing: false, // keep the frozen snapshot exactly as received; the swap is one reference change
  })
  const snapshot = viewQ.data
  const [selection, setSelection] = useState<Selection>(null)
  const selectBuilding = useCallback((id: string) => setSelection({ kind: 'building', id }), [])
  const selectCitizen = useCallback((id: string) => setSelection({ kind: 'citizen', id }), [])
  const clearSelection = useCallback(() => setSelection(null), [])
  const refresh = useCallback(() => void viewQ.refetch(), [viewQ])

  // details/companies/summary were fetched against the previous snapshot: refetch them for the new one
  useEffect(() => {
    if (snapshot) void queryClient.invalidateQueries({ queryKey: ['api', worldId] })
  }, [snapshot, queryClient, worldId])

  if (viewQ.error instanceof ApiError && viewQ.error.code === 'WORLD_NOT_FOUND' && !snapshot) {
    return <WorldGuidance reason="not_found" raw={worldId} />
  }
  if (!ds || !snapshot) {
    const error = dsQ.error ?? viewQ.error
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-100 p-4">
        {error ? (
          <div role="alert" className="space-y-2 text-center">
            <p className="text-red-700">월드를 불러오지 못했습니다: {errText(error)}</p>
            <button type="button" className="rounded bg-slate-800 px-3 py-1 text-sm text-white" onClick={() => void (dsQ.error ? dsQ.refetch() : viewQ.refetch())}>
              다시 시도
            </button>
          </div>
        ) : (
          <p>월드를 불러오는 중…</p>
        )}
      </div>
    )
  }

  return (
    <div className="relative h-full w-full">
      {/* Canvas lives here for good: API errors only change the HTML overlays around it */}
      <RestCityScene
        ds={ds}
        snapshot={snapshot}
        selection={selection}
        onSelectBuilding={selectBuilding}
        onSelectCitizen={selectCitizen}
        onClear={clearSelection}
      />
      <StatusBar snapshot={snapshot} refreshing={viewQ.isFetching} error={viewQ.isError ? errText(viewQ.error) : null} onRefresh={refresh} />
      {snapshot.buildings.length === 0 && snapshot.citizens.length === 0 ? (
        <p className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded bg-black/70 px-3 py-1 text-xs text-white">이 월드에는 건물과 시민이 아직 없습니다.</p>
      ) : null}
      <SidePanel ds={ds} snapshot={snapshot} selection={selection} />
    </div>
  )
}
