import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { ApiError } from '../api/client'
import type { DataSource } from '../api/dataSource'
import type { WorldSnapshot } from '../api/snapshot'
import type { Selection } from '../render/citizens/types'

type Tab = 'detail' | 'companies' | 'summary'
const PAGE = { limit: 500 } // backend max; total is shown when it exceeds the page

const errText = (e: unknown) => (e instanceof ApiError ? `${e.code}: ${e.message}` : String(e))

// Every response carries its own as_of_tick: flag it when it is not the snapshot's tick (never merged).
export function TickFlag({ tick, snapshot }: { tick: number; snapshot: WorldSnapshot }) {
  const same = tick === snapshot.as_of_tick
  return (
    <div data-testid="tick-flag" className={same ? 'text-slate-400' : 'font-semibold text-amber-300'}>
      Tick {tick} 기준{same ? '' : ` — 스냅샷(Tick ${snapshot.as_of_tick})과 다름`}
    </div>
  )
}

function Async<T>({ q, children }: { q: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>
  if (q.isError) return <p role="alert" className="text-red-300">{errText(q.error)}</p>
  return <p className="text-slate-300">불러오는 중…</p>
}

// signal ties the request to the query lifetime: unmount / world change aborts it.
function useApi<T>(ds: DataSource, key: unknown[], fn: (signal: AbortSignal) => Promise<T>, enabled = true) {
  return useQuery({
    queryKey: ['api', ds.worldId, ...key],
    queryFn: ({ signal }) => fn(signal),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    throwOnError: false,
  })
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-slate-400">{k}</span>
      <span className="break-all text-right">{v}</span>
    </div>
  )
}

interface Ctx {
  ds: DataSource
  snapshot: WorldSnapshot
  openCompany: (id: string) => void
}

function BuildingDetail({ ds, openCompany, id }: Ctx & { id: string }) {
  const q = useApi(ds, ['building', id], (s) => ds.getBuilding(id, s))
  return (
    <Async q={q}>
      {(b) => (
        <div className="space-y-1">
          <h3 className="font-semibold">건물 {b.type}</h3>
          <Row k="id" v={b.id} />
          <Row k="위치(tile)" v={`${b.tile_x}, ${b.tile_y} (${b.width}x${b.height})`} />
          <Row k="수용" v={`${b.occupied_capacity} / ${b.capacity}`} />
          <Row k="상태" v={b.status} />
          <Row k="가구 수" v={b.household_count} />
          <Row
            k="회사"
            v={
              b.company_ids.length === 0 ? (
                '없음'
              ) : (
                <span className="flex flex-col items-end">
                  {b.company_ids.map((c) => (
                    <button key={c} type="button" className="underline" onClick={() => openCompany(c)}>
                      {c}
                    </button>
                  ))}
                </span>
              )
            }
          />
        </div>
      )}
    </Async>
  )
}

function CitizenDetail({ ds, snapshot, id, openCompany }: Ctx & { id: string }) {
  const q = useApi(ds, ['citizen', id], (s) => ds.getCitizen(id, s))
  return (
    <Async q={q}>
      {(c) => (
        <div className="space-y-1">
          <h3 className="font-semibold">시민 {c.name}</h3>
          <TickFlag tick={c.as_of_tick} snapshot={snapshot} />
          <Row k="id" v={c.id} />
          <Row k="나이" v={c.age} />
          <Row k="활동" v={c.current_activity} />
          <Row k="현재 건물" v={c.current_building_id ?? '-'} />
          <Row k="고용" v={c.employment_status} />
          <Row k="행복 / 건강" v={`${c.happiness} / ${c.health}`} />
          <Row k="현금" v={c.cash_balance ?? '-'} />
          {c.employment ? (
            <Row
              k="직장"
              v={
                <button type="button" className="underline" onClick={() => openCompany(c.employment!.company_id)}>
                  {c.employment.company_id} (급여 {c.employment.salary})
                </button>
              }
            />
          ) : null}
          {c.movement ? <Row k="이동" v={`${c.movement.start_tick} → ${c.movement.arrival_tick}`} /> : null}
        </div>
      )}
    </Async>
  )
}

function CompanyDetail({ ds, snapshot, id, back }: { ds: DataSource; snapshot: WorldSnapshot; id: string; back: () => void }) {
  const q = useApi(ds, ['company', id], (s) => ds.getCompany(id, s))
  const emp = useApi(ds, ['company', id, 'employees'], (s) => ds.getCompanyEmployees(id, PAGE, s))
  return (
    <div className="space-y-2">
      <button type="button" className="underline" onClick={back}>
        ← 목록
      </button>
      <Async q={q}>
        {(c) => (
          <div className="space-y-1">
            <h3 className="font-semibold">{c.name}</h3>
            <TickFlag tick={c.as_of_tick} snapshot={snapshot} />
            <Row k="업종" v={c.industry} />
            <Row k="상태" v={c.status} />
            <Row k="건물" v={c.building_id ?? '-'} />
            <Row k="직원" v={`${c.employee_count} / ${c.employee_capacity} (재직 ${c.active_employees})`} />
            <Row k="기본급 / 운영비" v={`${c.base_wage} / ${c.operating_cost}`} />
            <Row k="현금" v={c.cash_balance ?? '-'} />
          </div>
        )}
      </Async>
      <h4 className="font-semibold">직원</h4>
      <Async q={emp}>
        {(p) => (
          <div>
            <TickFlag tick={p.as_of_tick} snapshot={snapshot} />
            <p className="text-slate-400">총 {p.total}명{p.total > p.items.length ? ` (${p.items.length}명 표시)` : ''}</p>
            <ul>
              {p.items.map((e) => (
                <li key={e.id}>
                  {e.name} {e.employment ? `· 급여 ${e.employment.salary}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Async>
    </div>
  )
}

function Companies({ ds, snapshot, selected, setSelected }: { ds: DataSource; snapshot: WorldSnapshot; selected: string | null; setSelected: (id: string | null) => void }) {
  const q = useApi(ds, ['companies'], (s) => ds.getCompanies(PAGE, s))
  if (selected) return <CompanyDetail ds={ds} snapshot={snapshot} id={selected} back={() => setSelected(null)} />
  return (
    <Async q={q}>
      {(p) => (
        <div>
          <TickFlag tick={p.as_of_tick} snapshot={snapshot} />
          <p className="text-slate-400">총 {p.total}개{p.total > p.items.length ? ` (${p.items.length}개 표시)` : ''}</p>
          {p.items.length === 0 ? <p className="text-slate-300">회사가 없습니다.</p> : null}
          <ul>
            {p.items.map((c) => (
              <li key={c.id}>
                <button type="button" className="w-full text-left underline" onClick={() => setSelected(c.id)}>
                  {c.name} · {c.industry} · {c.status} · {c.employee_count}/{c.employee_capacity}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Async>
  )
}

function Summary({ ds, snapshot }: { ds: DataSource; snapshot: WorldSnapshot }) {
  const q = useApi(ds, ['summary'], (s) => ds.getSummary(s))
  return (
    <Async q={q}>
      {(s) => (
        <div className="space-y-1">
          <TickFlag tick={s.as_of_tick} snapshot={snapshot} />
          <Row k="인구" v={s.population} />
          <Row k="취업자" v={s.employed} />
          <Row k="실업률" v={s.unemployment_rate} />
          <Row k="회사(활성/위기/파산)" v={`${s.companies.active} / ${s.companies.distressed} / ${s.companies.bankrupt}`} />
          <Row k="정부 금고" v={s.government_treasury} />
          <Row k="도시 내부 자금" v={s.city_internal_money} />
          <h4 className="pt-1 font-semibold">지표</h4>
          {s.latest_metrics.length === 0 ? <p className="text-slate-300">지표 없음</p> : null}
          {s.latest_metrics.map((m) => (
            <Row key={`${m.metric_code}-${m.tick}`} k={`${m.metric_code} (T${m.tick})`} v={`${m.metric_value} ${m.unit}`} />
          ))}
        </div>
      )}
    </Async>
  )
}

interface Props {
  ds: DataSource
  snapshot: WorldSnapshot
  selection: Selection
}

export function SidePanel({ ds, snapshot, selection }: Props) {
  const [tab, setTab] = useState<Tab>('detail')
  const [company, setCompany] = useState<string | null>(null)
  const [seenSelection, setSeenSelection] = useState(selection)
  // a new map selection brings the detail tab forward (derived-state reset, no effect)
  if (selection !== seenSelection) {
    setSeenSelection(selection)
    if (selection) setTab('detail')
  }
  const openCompany = (id: string) => {
    setCompany(id)
    setTab('companies')
  }
  const ctx = { ds, snapshot, openCompany }
  const tabs: [Tab, string][] = [
    ['detail', '상세'],
    ['companies', '회사'],
    ['summary', '요약'],
  ]
  return (
    <aside className="absolute bottom-2 right-2 top-2 flex w-80 flex-col rounded bg-black/70 font-mono text-xs text-white">
      <div className="flex border-b border-white/20">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" onClick={() => setTab(t)} className={`flex-1 py-1 ${tab === t ? 'bg-white/20' : ''}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {tab === 'detail' &&
          (selection?.kind === 'building' ? (
            <BuildingDetail key={selection.id} {...ctx} id={selection.id} />
          ) : selection?.kind === 'citizen' ? (
            <CitizenDetail key={selection.id} {...ctx} id={selection.id} />
          ) : (
            <p className="text-slate-300">건물이나 시민을 클릭하세요.</p>
          ))}
        {tab === 'companies' && <Companies ds={ds} snapshot={snapshot} selected={company} setSelected={setCompany} />}
        {tab === 'summary' && <Summary ds={ds} snapshot={snapshot} />}
      </div>
    </aside>
  )
}

