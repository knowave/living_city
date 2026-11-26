import { useState } from 'react'
import { isUuid } from '../api/config'

const REASON = {
  missing: '월드 ID가 지정되지 않았습니다.',
  invalid: '월드 ID 형식이 올바르지 않습니다(UUID 필요).',
  not_found: '해당 월드를 서버에서 찾을 수 없습니다(WORLD_NOT_FOUND).',
} as const

export type GuidanceReason = keyof typeof REASON

interface Props {
  reason: GuidanceReason
  raw?: string | null
}

// Full-screen guidance for a missing / invalid / unknown world. Navigates with ?world= (no POST /worlds here).
export function WorldGuidance({ reason, raw }: Props) {
  const [value, setValue] = useState(raw ?? '')
  const trimmed = value.trim()
  const valid = isUuid(trimmed)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return
    const params = new URLSearchParams(location.search)
    params.set('world', trimmed.toLowerCase())
    location.assign(`${location.pathname}?${params}`)
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-slate-100 p-4">
      <form onSubmit={submit} className="w-full max-w-md space-y-3 rounded bg-white p-6 shadow">
        <h1 className="text-lg font-semibold">월드를 선택하세요</h1>
        <p role="alert" className="text-sm text-red-700">
          {REASON[reason]}
          {raw ? <span className="block break-all font-mono text-xs">입력값: {raw}</span> : null}
        </p>
        <p className="text-sm text-slate-600">
          백엔드에서 만든 월드 ID를 입력하세요. 또는 <code>?world=&lt;uuid&gt;</code>, <code>VITE_WORLD_ID</code>, Mock은{' '}
          <code>?source=mock</code>.
        </p>
        <input
          aria-label="월드 ID"
          className="w-full rounded border px-2 py-1 font-mono text-sm"
          placeholder="00000000-0000-0000-0000-000000000000"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        {trimmed && !valid ? <p className="text-xs text-red-700">UUID 형식이 아닙니다.</p> : null}
        <button type="submit" disabled={!valid} className="rounded bg-slate-800 px-3 py-1 text-sm text-white disabled:opacity-40">
          열기
        </button>
      </form>
    </div>
  )
}
