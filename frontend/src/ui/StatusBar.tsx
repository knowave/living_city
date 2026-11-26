import type { WorldSnapshot } from '../api/snapshot'

interface Props {
  snapshot: WorldSnapshot
  refreshing: boolean
  error: string | null // refetch failure; the old snapshot stays on screen
  onRefresh: () => void
}

export function StatusBar({ snapshot, refreshing, error, onRefresh }: Props) {
  const { world } = snapshot
  return (
    <div className="absolute left-1/2 top-2 flex -translate-x-1/2 items-center gap-3 rounded bg-black/70 px-3 py-1 font-mono text-xs text-white">
      <span data-testid="snapshot-tick">Tick {snapshot.as_of_tick} 기준 스냅샷</span>
      <span data-testid="server-status">
        {world.status}
        {world.runner ? ` · runner ${world.runner.state}` : ''} · {world.speed}x
      </span>
      <button type="button" onClick={onRefresh} disabled={refreshing} className="rounded bg-white/20 px-2 py-0.5 hover:bg-white/30 disabled:opacity-50">
        {refreshing ? '불러오는 중…' : '다시 불러오기'}
      </button>
      {error ? <span className="text-red-300" role="alert">새로고침 실패: {error}</span> : null}
    </div>
  )
}
