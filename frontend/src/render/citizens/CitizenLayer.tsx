import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { ChunkSets } from '../chunks/visibility'
import type { WorldSnapshot } from '../../api/snapshot'
import type { CityMap } from '../map/types'
import { useRenderCount } from '../perf/renderCount'
import { CitizenInstanceManager } from './CitizenInstanceManager'
import { CitizenSystem } from './CitizenSystem'
import type { Speed } from './SimClock'

export interface CitizenLayerApi {
  system: CitizenSystem | null
  mesh: THREE.InstancedMesh | null
  cpu: { last: number; avg: number; max: number } // ms of all per-frame citizen work, avg over last 60 frames
  resetCpu(): void
}

export interface CitizenLayerProps {
  city: CityMap
  count: number // mock mode only: 0 | 100 | 500 | 1000
  snapshot?: WorldSnapshot | null // REST mode when defined (null = not loaded yet); mock mode when undefined
  speed: Speed
  setsRef: { current: ChunkSets | null }
  selectedCitizenId: string | null
  onSelectCitizen: (id: string) => void
  apiRef: { current: CitizenLayerApi }
}

const WINDOW = 60
const REST_CAPACITY = 1024 // fixed so a refetch never recreates the InstancedMesh; surplus citizens are not drawn

export function CitizenLayer({ city, count, snapshot, speed, setsRef, selectedCitizenId, onSelectCitizen, apiRef }: CitizenLayerProps) {
  useRenderCount('CitizenLayer')
  const groupRef = useRef<THREE.Group>(null)
  const managerRef = useRef<CitizenInstanceManager | null>(null)
  const speedRef = useRef(speed)
  const selectedRef = useRef(selectedCitizenId)
  const samples = useRef<number[]>([])

  useEffect(() => {
    speedRef.current = speed
    selectedRef.current = selectedCitizenId
  })

  useEffect(() => {
    const api = apiRef.current
    api.resetCpu = () => {
      api.cpu.last = api.cpu.avg = api.cpu.max = 0
      samples.current = []
    }
    return () => {
      api.system = null
      api.mesh = null
    }
  }, [apiRef])

  const rest = snapshot !== undefined

  useEffect(() => {
    const api = apiRef.current
    const manager = new CitizenInstanceManager(rest ? REST_CAPACITY : count)
    groupRef.current!.add(manager.mesh)
    managerRef.current = manager
    api.mesh = manager.mesh
    api.resetCpu()
    return () => {
      manager.dispose()
      managerRef.current = null
      api.mesh = null
    }
  }, [rest ? 0 : count, rest, apiRef]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const api = apiRef.current
    let live = true
    if (rest) {
      api.system = new CitizenSystem(city)
    } else {
      // mock code stays out of the REST bundle graph
      void import('./mock/mockCitizenSystem').then(({ createMockCitizenSystem }) => {
        if (live) api.system = createMockCitizenSystem(city, count, performance.now(), speedRef.current)
      })
    }
    return () => {
      live = false
      api.system = null
    }
  }, [city, rest ? 0 : count, rest, apiRef]) // eslint-disable-line react-hooks/exhaustive-deps

  // refetch: swap citizen data in place; manager / mesh / system are kept
  useEffect(() => {
    if (snapshot) apiRef.current.system?.replaceSnapshot(snapshot)
  }, [snapshot, city, apiRef])

  useEffect(() => {
    apiRef.current.system?.setSpeed(speed, performance.now())
  }, [speed, city, count, apiRef])

  useFrame(() => {
    const api = apiRef.current
    const system = api.system
    const manager = managerRef.current
    if (!system || !manager) return
    const t0 = performance.now()
    system.frame(t0, setsRef.current)
    const sel = selectedRef.current
    manager.write(system, sel ? (system.store.index.get(sel) ?? -1) : -1)
    const dt = performance.now() - t0
    const s = samples.current
    s.push(dt)
    if (s.length > WINDOW) s.shift()
    api.cpu.last = dt
    api.cpu.avg = s.reduce((a, b) => a + b, 0) / s.length
    if (dt > api.cpu.max) api.cpu.max = dt
  })

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4 || e.instanceId === undefined) return
    const id = managerRef.current?.citizenIdAt(e.instanceId)
    if (!id) return
    e.stopPropagation()
    onSelectCitizen(id)
  }

  return <group ref={groupRef} onClick={onClick} />
}
