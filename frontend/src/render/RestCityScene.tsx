import { useQuery } from '@tanstack/react-query'
import { Canvas } from '@react-three/fiber'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DataSource } from '../api/dataSource'
import type { WorldSnapshot } from '../api/snapshot'
import { IsometricCamera } from './camera/IsometricCamera'
import type { ChunkManager } from './chunks/ChunkManager'
import { assertMapMeta } from './chunks/chunkFetcher'
import { ChunkLayer } from './chunks/ChunkLayer'
import type { ChunkSets } from './chunks/visibility'
import type { Selection } from './citizens/types'
import { CitizenLayer, type CitizenLayerApi } from './citizens/CitizenLayer'
import { DebugMeter, type DebugBridge, type DebugStats } from './perf/DebugMeter'
import { toBuildingIndex } from './map/mapper'
import type { CityMap } from './map/types'

export interface RestCitySceneProps {
  ds: DataSource
  snapshot: WorldSnapshot
  selection: Selection
  onSelectBuilding: (id: string) => void
  onSelectCitizen: (id: string) => void
  onClear: () => void
}

const warn = (msg: string) => console.warn(msg)
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Chunks come from /chunks; buildings and citizens only from the snapshot (nothing generated here).
export function RestCityScene({ ds, snapshot, selection, onSelectBuilding, onSelectCitizen, onClear }: RestCitySceneProps) {
  const managerRef = useRef<ChunkManager | null>(null)
  const setsRef = useRef<ChunkSets | null>(null)
  const statsRef = useRef<DebugStats | null>(null)
  const snapshotRef = useRef<WorldSnapshot | null>(snapshot)
  const apiRef = useRef<CitizenLayerApi>({ system: null, mesh: null, cpu: { last: 0, avg: 0, max: 0 }, resetCpu() {} })
  const bridgeRef = useRef<DebugBridge>({ selection, setCount() {}, setSpeed() {} })
  useEffect(() => {
    snapshotRef.current = snapshot
    bridgeRef.current = { ...bridgeRef.current, selection }
  }, [snapshot, selection])
  const [chunkError, setChunkError] = useState<string | null>(null)
  // identity fixed for the world (RestWorld is keyed by worldId): changing it would rebuild the manager
  const [city] = useState<CityMap>(() => ({ worldId: ds.worldId, chunks: new Map(), ...toBuildingIndex(snapshot.buildings, () => {}) }))
  const buildings = useMemo(() => {
    const unknown = [0]
    const idx = toBuildingIndex(snapshot.buildings, () => unknown[0]++)
    if (unknown[0] > 0) warn(`map: ${unknown[0]} building(s) with unknown type`)
    return idx
  }, [snapshot])

  const merged = useMemo<CityMap>(() => ({ ...city, ...buildings }), [city, buildings])

  const metaQ = useQuery({
    queryKey: ['map', ds.worldId],
    queryFn: async ({ signal }) => {
      const meta = await ds.getMapMeta(signal)
      assertMapMeta(meta)
      return meta
    },
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  })
  // same string -> no re-render, so a burst of failed ranges shows one banner
  const onChunkError = useCallback((e: unknown) => setChunkError(errMsg(e)), [])
  const onSelect = onSelectBuilding
  const buildingId = selection?.kind === 'building' ? selection.id : null
  const citizenId = selection?.kind === 'citizen' ? selection.id : null
  const mapError = metaQ.isError ? errMsg(metaQ.error) : null

  return (
    <>
      <Canvas onPointerMissed={onClear}>
        <color attach="background" args={['#cfe6f5']} />
        <ambientLight intensity={0.7} />
        <directionalLight position={[40, 80, 20]} intensity={1.2} />
        <IsometricCamera />
        {metaQ.isSuccess ? (
          <ChunkLayer
            city={city}
            source={ds}
            buildings={buildings}
            onChunkError={onChunkError}
            selectedId={buildingId}
            onSelect={onSelect}
            managerRef={managerRef}
            setsRef={setsRef}
          />
        ) : null}
        <CitizenLayer
          city={merged}
          count={0}
          snapshot={snapshot}
          speed={1}
          setsRef={setsRef}
          selectedCitizenId={citizenId}
          onSelectCitizen={onSelectCitizen}
          apiRef={apiRef}
        />
        <DebugMeter managerRef={managerRef} city={merged} selectedId={buildingId} statsRef={statsRef} apiRef={apiRef} bridgeRef={bridgeRef} snapshotRef={snapshotRef} />
      </Canvas>
      {mapError || chunkError ? (
        <div role="alert" className="absolute left-2 top-2 max-w-xs rounded bg-red-900/90 px-2 py-1 text-xs text-white">
          {mapError ? `지도 정보 오류: ${mapError}` : `청크 불러오기 실패: ${chunkError}`}
          {!mapError ? (
            <button type="button" className="ml-2 underline" onClick={() => setChunkError(null)}>
              닫기
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
