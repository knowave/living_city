// Usage: node scripts/cdp-rest-check.mjs --world <uuid> [--app http://localhost:5173] [--api http://localhost:8000/api/v1]
//        [--out DIR] [--no-kill]   (--no-kill skips the "backend stopped" phase, which pkill's and restarts uvicorn)
// Needs: `yarn dev` (Vite proxy /api -> :8000), uvicorn + PostgreSQL, and a PAUSED world with moving citizens.
// Phase 4 REST integration check (AC5-AC18). The world is created/paused beforehand via the backend API (test setup only);
// this script only PATCHes /simulation (RUNNING/PAUSED) for the RUNNING-state checks and restarts uvicorn in the kill phase.
import { spawn, execSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d)
const WID = arg('--world')
const APP = arg('--app', 'http://localhost:5173')
const API = arg('--api', 'http://localhost:8000/api/v1')
const OUT = arg('--out', join(tmpdir(), 'lc-rest'))
const NO_KILL = argv.includes('--no-kill')
const ONLY = arg('--only', null)?.split(',') // e.g. --only citizens,refetch (blocks: snapshot map buildings citizens companies refetch perf reload guidance running down)
const ph = (n) => !ONLY || ONLY.includes(n)
const BACKEND_DIR = arg('--backend', '/Users/ian/private/living_city/backend')
if (!WID) { console.error('--world <uuid> required'); process.exit(2) }
const CHROME = process.env.CHROME_PATH ??
  '/Users/ian/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms: ${msg}`)), ms))])
const freePort = () => new Promise((res, rej) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => res(port)) }); s.on('error', rej) })
const W = `${API}/worlds/${WID}`
const J = async (p) => { const r = await fetch(`${W}${p}`); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json() }
const patchSim = (status) => fetch(`${W}/simulation`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) }).then((r) => r.json())
const waitHealth = async (ok) => { for (let i = 0; i < 60; i++) { try { const r = await fetch(`${API}/health`); if (r.ok === ok) return } catch { if (!ok) return } await sleep(500) } throw new Error('health wait timeout') }

const report = { app: APP, world: WID, errors: [], criteria: {}, metrics: {}, screenshots: [] }
const crit = (name, pass, detail) => { report.criteria[name] = { pass: !!pass, detail } }
const near = (a, b, e) => Math.abs(a - b) <= e

let chrome, profile, ws
async function main() {
  mkdirSync(OUT, { recursive: true })
  profile = mkdtempSync(join(tmpdir(), 'lc-chrome-'))
  const port = await freePort()
  chrome = spawn(CHROME, ['--headless=new', '--use-angle=metal', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' })
  let target
  for (let i = 0; i < 50 && !target; i++) { try { target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json() } catch { await sleep(200) } }
  if (!target?.webSocketDebuggerUrl) throw new Error('Chrome DevTools not reachable')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await withTimeout(new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')) }), 10000, 'ws open')
  let id = 0
  const pending = new Map()
  const net = [] // { id, url, method, status, failed, canceled }
  const netById = new Map()
  let quietErrors = false // ignore console errors while we deliberately break the backend
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); if (d.error) rej(new Error(d.error.message)); else res(d.result); return }
    const p = d.params
    if (d.method === 'Network.requestWillBeSent') { const r = { id: p.requestId, url: p.request.url, method: p.request.method, t: Date.now() }; net.push(r); netById.set(p.requestId, r) }
    else if (d.method === 'Network.responseReceived') { const r = netById.get(p.requestId); if (r) r.status = p.response.status }
    else if (d.method === 'Network.loadingFailed') { const r = netById.get(p.requestId); if (r) { r.failed = true; r.canceled = p.canceled } }
    else if (quietErrors) return
    else if (d.method === 'Runtime.exceptionThrown') report.errors.push('exception: ' + (p.exceptionDetails.exception?.description ?? p.exceptionDetails.text))
    else if (d.method === 'Runtime.consoleAPICalled' && p.type === 'error') report.errors.push('console.error: ' + p.args.map((a) => a.value ?? a.description).join(' ').slice(0, 300))
  }
  const send = (method, params = {}) => withTimeout(new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) }), 60000, method)
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception?.description ?? expr))
    return r.result.value
  }
  const until = async (expr, ms, msg) => {
    const end = Date.now() + ms
    while (Date.now() < end) { try { if (await ev(expr)) return } catch {} await sleep(100) }
    throw new Error(`timeout ${ms}ms waiting for: ${msg}`)
  }
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); const p = join(OUT, name); writeFileSync(p, Buffer.from(r.data, 'base64')); report.screenshots.push(p) }
  const gcHeap = async () => { await send('HeapProfiler.collectGarbage'); return (await send('Runtime.getHeapUsage')).usedSize }
  const raf2 = () => ev('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
  const click = async (p) => { await mouse('mouseMoved', p.x, p.y, { buttons: 0 }); await mouse('mousePressed', p.x, p.y); await mouse('mouseReleased', p.x, p.y) }
  const D = (e) => ev(`window.__lcDebug.${e}`)
  const panel = () => ev(`document.querySelector('aside')?.innerText ?? ''`)
  const body = () => ev('document.body.innerText')
  const clickText = (sel, text) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!b) return false; b.click(); return true })()`)
  const apiNet = (re) => net.filter((r) => new RegExp(re).test(new URL(r.url).pathname) && r.method === 'GET')
  const bodyOf = async (r) => JSON.parse((await send('Network.getResponseBody', { requestId: r.id })).body)
  const keyNums = (k) => k.match(/-?\d+/g).map(Number)

  await send('Network.enable'); await send('Runtime.enable'); await send('Page.enable'); await send('HeapProfiler.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
  // in-page: long tasks + time to "first full render" (snapshot + citizens + chunks drained)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__lt = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)) }).observe({ type: 'longtask', buffered: true }) } catch {}
    ;(function poll() { const D = window.__lcDebug; const s = D && D.stats(); const c = D && D.citizenStats()
      if (!window.__ready && D && D.snapshot() && s && c && c.total > 0 && s.activeChunks > 0 && s.pendingChunks === 0) window.__ready = { t: performance.now(), chunks: s.activeChunks, citizens: c.total }
      requestAnimationFrame(poll) })()` })

  const open = async (query) => {
    net.length = 0
    await send('Page.navigate', { url: `${APP}/${query}` })
    await sleep(300)
  }
  const ready = async () => { await until('!!window.__ready', 120000, 'first full render'); await sleep(800); return ev('window.__ready') }
  const REF = {}
  const loadRef = async () => {
    REF.view = await J('/view'); REF.map = await J('/map')
    REF.byId = new Map(REF.view.buildings.map((b) => [b.id, b]))
  }
  await loadRef()
  report.metrics.restWorld = { as_of_tick: REF.view.as_of_tick, status: REF.view.world.status, citizens: REF.view.citizens.length, buildings: REF.view.buildings.length, companies: REF.view.companies.length }

  // ---------------- cold loads (initial load time) ----------------
  const loads = []
  for (let i = 0; i < 3; i++) {
    await open(`?world=${WID}`)
    const r = await ready()
    loads.push(Math.round(r.t))
  }
  report.metrics.initialLoadMs = loads
  report.metrics.initialLoadNote = 'ms from navigation start to first rAF with snapshot + citizens + chunks drained (Vite dev, unbundled modules)'
  await open(`?world=${WID}`)
  await ready()
  report.metrics.longTasksDuringLoad = await ev('window.__lt.slice()')
  await shot('rest-loaded.png')

  // ---------------- AC5 snapshot ----------------
  if (ph('snapshot')) {
    const snap = await D('snapshot()')
    const viewReqs = apiNet('/view$')
    const viewBody = viewReqs.length ? await bodyOf(viewReqs[viewReqs.length - 1]) : null
    crit('AC5 /view requested exactly once on load', viewReqs.length === 1, viewReqs.length)
    crit('AC5 snapshot() == /view response (as_of_tick,event_cursor,worldId)', viewBody && snap.as_of_tick === viewBody.as_of_tick && snap.event_cursor === viewBody.event_cursor && snap.worldId === WID, { snap, body: viewBody && { t: viewBody.as_of_tick, c: viewBody.event_cursor } })
    crit('AC5 snapshot() == direct REST /view (PAUSED)', snap.as_of_tick === REF.view.as_of_tick && snap.event_cursor === REF.view.event_cursor, { snap, rest: { t: REF.view.as_of_tick, c: REF.view.event_cursor } })
    const tickTxt = await ev(`document.querySelector('[data-testid=snapshot-tick]')?.innerText`)
    const stTxt = await ev(`document.querySelector('[data-testid=server-status]')?.innerText`)
    crit('AC6 displayed tick == as_of_tick', tickTxt === `Tick ${snap.as_of_tick} 기준 스냅샷`, tickTxt)
    crit('AC16 server status shown', !!stTxt && stTxt.includes(REF.view.world.status), stTxt)
  }
  // ---------------- AC8/AC9 map + chunks ----------------
  if (ph('map')) {
    const maps = apiNet('/map$')
    const mapsLive = maps.filter((m) => !m.failed)
    crit('AC8 /map requested once and answered 200 (a StrictMode-aborted first attempt is tolerated)', mapsLive.length === 1 && mapsLive[0].status === 200 && maps.length <= 2, maps.map((m) => ({ s: m.status, canceled: !!m.canceled, failed: !!m.failed })))
    crit('AC8 /map meta 512x512, chunk 32, 16x16', REF.map.width === 512 && REF.map.height === 512 && REF.map.chunk_size === 32 && REF.map.chunks_x === 16 && REF.map.chunks_y === 16, REF.map)
    const keys = await D('activeKeys()')
    report.metrics.sampleActiveKey = keys[0]
    const nums = keys.map(keyNums)
    crit('AC8 active chunk keys within 16x16 grid', nums.length > 0 && nums.every(([x, y]) => x >= 0 && y >= 0 && x < 16 && y < 16), { n: nums.length })
    const reqs = apiNet('/chunks$')
    const seen = new Map(); let overlaps = 0; let incl = true
    for (const r of reqs) {
      const q = new URL(r.url).searchParams; const [x0, x1, y0, y1] = ['x_min', 'x_max', 'y_min', 'y_max'].map((k) => Number(q.get(k)))
      if ([x0, x1, y0, y1].some(Number.isNaN) || x1 < x0 || y1 < y0 || x0 < 0 || y0 < 0 || x1 > 15 || y1 > 15) incl = false
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = `${x},${y}`; if (seen.has(k)) overlaps++; seen.set(k, (seen.get(k) ?? 0) + 1) }
    }
    crit('AC9 chunk range params valid inclusive chunk coords in 0..15', reqs.length > 0 && incl, reqs.map((r) => new URL(r.url).search))
    crit('AC9 no chunk key requested twice (load)', overlaps === 0, { requests: reqs.length, keys: seen.size, overlaps })
    crit('AC9 requested keys cover active keys', nums.every(([x, y]) => seen.has(`${x},${y}`)), { active: nums.length, requested: seen.size })
    crit('AC9 only needed chunks (requested < 256, <= active+ring)', seen.size < 256 && seen.size <= nums.length + 12, { requested: seen.size, active: nums.length })
    crit('AC9 all chunk requests 200', reqs.every((r) => r.status === 200), reqs.map((r) => r.status))
    const u0 = new URL(reqs[0].url)
    const rb = await bodyOf(reqs[0]); const direct = await (await fetch(`${API}${u0.pathname.replace('/api/v1', '')}${u0.search}`)).json()
    crit('AC9 browser /chunks response == direct REST', JSON.stringify(rb) === JSON.stringify(direct), { n: direct.length })
    // pan around: new keys requested once, nothing re-requested
    const before = apiNet('/chunks$').length
    for (const [x, z] of [[60, 60], [300, 300], [480, 60], [256, 256]]) { await D(`panTo(${x}, ${z})`); await until('window.__lcDebug.stats().pendingChunks === 0', 60000, 'drain'); await raf2(); await sleep(300) }
    const all = apiNet('/chunks$'); const seen2 = new Map(); let dup = 0
    for (const r of all) { const q = new URL(r.url).searchParams; const [x0, x1, y0, y1] = ['x_min', 'x_max', 'y_min', 'y_max'].map((k) => Number(q.get(k))); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = `${x},${y}`; if (seen2.has(k)) dup++; seen2.set(k, 1) } }
    crit('AC9 panning requests new chunks only, no re-request (incl. pan back)', all.length > before && dup === 0, { newRequests: all.length - before, totalKeys: seen2.size, dup })
    const st = await D('stats()')
    report.metrics.afterPan = { activeChunks: st.activeChunks, geometries: st.geometries }
  }
  // ---------------- AC10 buildings ----------------
  if (ph('buildings')) {
    const view = REF.view; const bad = []; const xBad = []; const detailBad = []
    for (const b of view.buildings) {
      await D(`panTo(${b.tile_x + b.width / 2}, ${b.tile_y + b.height / 2})`); await raf2(); await sleep(60)
      const p = await D(`screenPointOf(${JSON.stringify(b.id)})`)
      const pt = await D(`screenPointOfTile(${b.tile_x + b.width / 2 - 0.5}, ${b.tile_y + b.height / 2 - 0.5})`)
      if (!p || !pt || !near(p.x, pt.x, 1.5)) xBad.push({ id: b.id, p, pt })
      if (!p) { bad.push({ id: b.id, why: 'no screen point' }); continue }
      await click(p)
      try { await until(`window.__lcDebug.selection()?.kind === 'building' && window.__lcDebug.selection().id === ${JSON.stringify(b.id)}`, 3000, 'select') } catch { bad.push({ id: b.id, sel: await D('selection()') }); continue }
      let txt = ''
      try { await until(`document.querySelector('aside')?.innerText.includes(${JSON.stringify(b.id)})`, 5000, 'detail'); txt = await panel() } catch { detailBad.push({ id: b.id, why: 'detail timeout' }); continue }
      const d = await J(`/buildings/${b.id}`)
      const want = [d.type, `${d.tile_x}, ${d.tile_y} (${d.width}x${d.height})`, `${d.occupied_capacity} / ${d.capacity}`, d.status, ...d.company_ids]
      const lines = txt.split('\n').map((l) => l.trim()); const hh = lines.indexOf('가구 수')
      const missing = want.filter((w) => !txt.includes(w))
      if (missing.length || lines[hh + 1] !== String(d.household_count) || d.tile_x !== b.tile_x || d.tile_y !== b.tile_y || d.width !== b.width || d.height !== b.height) detailBad.push({ id: b.id, missing, hh: lines[hh + 1], household_count: d.household_count })
    }
    crit(`AC10 all ${view.buildings.length} /view buildings rendered at tile_x/tile_y/width/height (screen x == footprint centre)`, xBad.length === 0, xBad.slice(0, 3))
    crit('AC10 every building clickable -> selection id', bad.length === 0, bad.slice(0, 3))
    crit('AC10 /buildings/{id} detail (type, footprint, capacity, status, company_ids, household_count) == REST', detailBad.length === 0, detailBad.slice(0, 3))
    await D('panTo(64, 64)'); await raf2()
  }
  // ---------------- AC11-13 citizens ----------------
  if (ph('citizens')) {
    const view = REF.view; const asOf = view.as_of_tick
    const cs = await D('citizenStats()')
    crit('AC11 100 citizens rendered (citizenStats.total)', cs.total === view.citizens.length && cs.total === 100, cs.total)
    crit('AC11 exactly 1 citizen InstancedMesh', (await D('citizenMeshes()')) === 1, await D('citizenMeshes()'))
    const bb = (id) => REF.byId.get(id)
    const infos = []
    for (const c of view.citizens) infos.push([c, await D(`citizenInfo(${JSON.stringify(c.id)})`)])
    crit('AC6 every citizen placed at as_of_tick (info.tick == as_of_tick)', infos.every(([, i]) => i && i.tick === asOf), infos.filter(([, i]) => !i || i.tick !== asOf).length)
    crit('AC12 moving flag == (movement != null) for all', infos.every(([c, i]) => i.moving === (c.movement != null)), infos.filter(([c, i]) => i.moving !== (c.movement != null)).length)
    const dBox = (p, b) => { const dx = Math.max(b.tile_x - p.x, 0, p.x - (b.tile_x + b.width)); const dz = Math.max(b.tile_y - p.z, 0, p.z - (b.tile_y + b.height)); return Math.hypot(dx, dz) }
    const still = infos.filter(([c]) => !c.movement)
    const stillBad = still.filter(([c, i]) => !c.current_building_id || !bb(c.current_building_id) || dBox(i.current, bb(c.current_building_id)) > 3)
    crit('AC13 non-moving citizens at their current_building entrance (<=3 tiles of footprint)', stillBad.length === 0, { still: still.length, bad: stillBad.slice(0, 3).map(([c, i]) => ({ id: c.id, act: c.current_activity, b: c.current_building_id, cur: i.current })) })
    const movers = infos.filter(([c]) => c.movement)
    const devs = []; const outside = []
    for (const [c, i] of movers) {
      const m = c.movement; const f = bb(m.from_building_id), t = bb(m.to_building_id)
      if (!(m.start_tick < asOf && asOf <= m.arrival_tick)) outside.push(c.id)
      const dF = dBox(i.current, f), dT = dBox(i.current, t)
      const prog = (asOf - m.start_tick) / (m.arrival_tick - m.start_tick)
      devs.push({ id: c.id, prog, geo: dF / (dF + dT || 1), dF, dT })
      const L = Math.hypot(f.tile_x - t.tile_x, f.tile_y - t.tile_y)
      if (dF + dT > 2.5 * L + 40) outside.push(c.id + ':far')
    }
    const meanDev = devs.reduce((s, d) => s + Math.abs(d.prog - d.geo), 0) / (devs.length || 1)
    crit('AC12 movers satisfy start_tick < as_of_tick <= arrival_tick & stay near their from->to corridor', movers.length > 0 && outside.length === 0, { movers: movers.length, outside: outside.slice(0, 3) })
    crit('AC12 mover progress along route ~ (as_of-start)/(arrival-start) (mean |straight-line fraction - progress| < 0.3; roads are Manhattan, informational)', meanDev < 0.3, { meanDev: +meanDev.toFixed(3), sample: devs.slice(0, 3) })
    const posA = await D(`citizenInfo(${JSON.stringify((movers[0] ?? infos[0])[0].id)})`); const t1 = await D('snapshot()'); const txt1 = await ev(`document.querySelector('[data-testid=snapshot-tick]').innerText`)
    await sleep(3500)
    const posB = await D(`citizenInfo(${JSON.stringify((movers[0] ?? infos[0])[0].id)})`); const t2 = await D('snapshot()'); const txt2 = await ev(`document.querySelector('[data-testid=snapshot-tick]').innerText`)
    crit('AC6 no local tick advance over 3.5 s (displayed tick, snapshot, mover position/info.tick unchanged)', txt1 === txt2 && t1.as_of_tick === t2.as_of_tick && posA.current.x === posB.current.x && posA.current.z === posB.current.z && posA.tick === posB.tick, { txt1, txt2, posA: posA.current, posB: posB.current })
    const tryClick = async (list) => {
      const out = { ok: 0, tried: 0, detailBad: [], miss: [] }
      for (const [c] of list.slice(0, Number(arg("--tries", 12)))) {
        out.tried++
        const i = await D(`citizenInfo(${JSON.stringify(c.id)})`)
        await D(`panTo(${i.current.x}, ${i.current.z})`); await raf2(); await sleep(80)
        const p = await D(`citizenScreenPoint(${JSON.stringify(c.id)})`); if (!p) { out.miss.push({ id: c.id, why: 'no screen point', slot: i.slot }); continue }
        await click(p)
        try { await until(`window.__lcDebug.selection()?.kind === 'citizen' && window.__lcDebug.selection().id === ${JSON.stringify(c.id)}`, 1500, 'sel') } catch { out.miss.push({ id: c.id, sel: await D('selection()'), slot: i.slot, p, act: c.current_activity }); continue }
        try { await until(`document.querySelector('aside')?.innerText.includes(${JSON.stringify(c.id)}) && document.querySelector('aside')?.innerText.includes('Tick')`, 5000, 'detail') } catch { out.detailBad.push({ id: c.id, why: 'timeout' }); continue }
        out.ok++
        const d = await J(`/citizens/${c.id}`); const txt = await panel()
        const want = [d.name, String(d.age), d.current_activity, d.current_building_id ?? '-', d.employment_status, `${d.happiness} / ${d.health}`, String(d.cash_balance ?? '-')]
        if (d.employment) want.push(d.employment.company_id, `급여 ${d.employment.salary}`)
        if (d.movement) want.push(`${d.movement.start_tick} → ${d.movement.arrival_tick}`)
        const missing = want.filter((w) => !txt.includes(w)); const tag = txt.includes(`Tick ${d.as_of_tick} 기준`)
        if (missing.length || !tag) out.detailBad.push({ id: c.id, missing, tag })
      }
      return out
    }
    const rm = await tryClick(movers), rs = await tryClick(still)
    crit('AC11 click moving citizen -> selection + /citizens/{id} detail == REST', rm.ok >= 1 && rm.detailBad.length === 0, rm)
    crit('AC11 click non-moving citizen -> selection + /citizens/{id} detail == REST', rs.ok >= 1 && rs.detailBad.length === 0, rs)
    await D('panTo(64, 64)'); await raf2()
    report.metrics.citizenPaths = (await D('citizenStats()')).perf
  }
  // ---------------- AC14 companies / summary ----------------
  if (ph('companies')) {
    await clickText('aside button', '회사')
    const list = await J('/companies?limit=500')
    await until(`document.querySelector('aside')?.innerText.includes('총 ${list.total}개')`, 8000, 'companies list')
    let txt = await panel()
    const missing = list.items.map((c) => `${c.name} · ${c.industry} · ${c.status} · ${c.employee_count}/${c.employee_capacity}`).filter((l) => !txt.includes(l))
    crit('AC14 companies list == REST /companies', list.items.length > 0 && missing.length === 0, { total: list.total, missing: missing.slice(0, 2) })
    const first = list.items[0]
    await clickText('aside button', first.name)
    const emp = await J(`/companies/${first.id}/employees?limit=500`); const det = await J(`/companies/${first.id}`)
    await until(`document.querySelector('aside')?.innerText.includes('총 ${emp.total}명')`, 8000, 'employees')
    txt = await panel()
    const wantC = [det.name, det.industry, det.status, `${det.employee_count} / ${det.employee_capacity} (재직 ${det.active_employees})`, `${det.base_wage} / ${det.operating_cost}`, String(det.cash_balance ?? '-')]
    const mc = wantC.filter((w) => !txt.includes(w)); const me = emp.items.map((e) => e.name).filter((n) => !txt.includes(n))
    crit('AC14 company detail == REST /companies/{id}', mc.length === 0, mc)
    crit('AC14 company employees == REST /companies/{id}/employees', me.length === 0 && emp.total > 0, { total: emp.total, missing: me.slice(0, 3) })
    await shot('rest-company.png')
    await clickText('aside button', '요약')
    const s = await J('/summary')
    await until(`document.querySelector('aside')?.innerText.includes('정부 금고')`, 8000, 'summary')
    txt = await panel()
    const ws2 = txt.split('\n').map((l) => l.trim())
    const val = (k) => ws2[ws2.indexOf(k) + 1]
    const ms = []
    for (const [k, v] of [['인구', s.population], ['취업자', s.employed], ['실업률', s.unemployment_rate], ['정부 금고', s.government_treasury], ['도시 내부 자금', s.city_internal_money], ['회사(활성/위기/파산)', `${s.companies.active} / ${s.companies.distressed} / ${s.companies.bankrupt}`]]) if (val(k) !== String(v)) ms.push({ k, ui: val(k), rest: v })
    const mm = s.latest_metrics.map((m) => `${m.metric_code} (T${m.tick})`).filter((l) => !ws2.includes(l))
    crit('AC14 /summary panel == REST', ms.length === 0 && mm.length === 0, { ms, mm: mm.slice(0, 2), metrics: s.latest_metrics.length })
    crit('AC16 tick flag on summary matches snapshot (same tick, PAUSED)', txt.includes(`Tick ${s.as_of_tick} 기준`) && !txt.includes('과 다름'), s.as_of_tick)
    await clickText('aside button', '상세')
  }
  // ---------------- AC7/AC15 refetch (PAUSED) ----------------
  if (ph('refetch')) {
    await ev(`document.querySelector('canvas').__tag = 'orig'`); await sleep(2000) // let chunk eviction settle after the previous pans
    const st0 = await D('stats()'); const keys0 = JSON.stringify((await D('activeKeys()')).sort())
    const nets0 = net.length, snap0 = await D('snapshot()')
    await clickText('button', '다시 불러오기')
    await until(`!document.querySelector('button')?.disabled && window.__lcDebug.snapshot()`, 10000, 'refetch'); await sleep(800)
    const views = net.slice(nets0).filter((r) => /\/view$/.test(new URL(r.url).pathname))
    const chunksAfter = net.slice(nets0).filter((r) => /\/(chunks|map)$/.test(new URL(r.url).pathname))
    const st1 = await D('stats()'); const keys1 = JSON.stringify((await D('activeKeys()')).sort()); const snap1 = await D('snapshot()')
    crit('AC7 refetch calls /view once', views.length === 1 && views[0].status === 200, views.length)
    crit('AC7 refetch PAUSED -> same snapshot (as_of_tick, event_cursor)', JSON.stringify(snap0) === JSON.stringify(snap1), { snap0, snap1 })
    crit('AC7 refetch does not re-request /map or /chunks (ChunkManager kept)', chunksAfter.length === 0, chunksAfter.map((r) => r.url))
    crit('AC7 Canvas element, geometry count, active chunk set unchanged after refetch', (await ev(`document.querySelector('canvas').__tag`)) === 'orig' && st0.geometries === st1.geometries && keys0 === keys1 && (await D('citizenMeshes()')) === 1, { g0: st0.geometries, g1: st1.geometries })
    const h0 = await gcHeap(); const g0 = (await D('stats()')).geometries; const t0 = (await D('stats()')).textures
    for (let i = 0; i < 20; i++) { await clickText('button', '다시 불러오기'); await until(`!document.querySelector('button')?.disabled`, 10000, 'refetch'); await sleep(150) }
    await sleep(800)
    const h1 = await gcHeap(); const s1 = await D('stats()')
    report.metrics.refetchX20 = { heapMB0: +(h0 / 1048576).toFixed(1), heapMB1: +(h1 / 1048576).toFixed(1), geometries: [g0, s1.geometries], textures: [t0, s1.textures] }
    crit('AC15 20x refetch: geometries/textures stable, heap growth < 5 MB after GC', s1.geometries === g0 && s1.textures === t0 && h1 - h0 < 5 * 1048576, report.metrics.refetchX20)
    crit('AC15 20x refetch: no new /map or /chunks requests', net.slice(nets0).filter((r) => /\/(chunks|map)$/.test(new URL(r.url).pathname)).length === 0, true)
    crit('AC15 20x refetch: single citizen InstancedMesh, same Canvas', (await D('citizenMeshes()')) === 1 && (await ev(`document.querySelector('canvas').__tag`)) === 'orig', true)
  }
  // ---------------- perf (REST, PAUSED) ----------------
  if (ph('perf')) {
    await D('panTo(256, 256)'); await sleep(2500)
    const fps = [], cpu = []; let last
    const end = Date.now() + 5000
    while (Date.now() < end) { const r = await ev(`({ s: __lcDebug.stats(), c: __lcDebug.citizenStats() })`); fps.push(r.s.fps); cpu.push(r.c.cpu.avg); last = r; await sleep(100) }
    const avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1)
    const lt1 = (await ev('window.__lt.slice()')).length
    await ev('window.__lt.length = 0')
    await mouse('mouseMoved', 960, 540, { buttons: 0 }); await mouse('mousePressed', 960, 540); let i = 0
    const dEnd = Date.now() + 5000
    while (Date.now() < dEnd) { i++; await mouse('mouseMoved', 960 + 200 * Math.sin(i / 8), 540 + 120 * Math.cos(i / 8), { buttons: 1 }); if (i % 10 === 0) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 960, y: 540, deltaX: 0, deltaY: (i / 10) % 2 ? -120 : 120 }); await sleep(30) }
    await mouse('mouseReleased', 960, 540, { buttons: 0 })
    const ltDrag = await ev('window.__lt.slice()')
    const heap = await gcHeap()
    report.metrics.perf = { fpsAvg: +avg(fps).toFixed(1), fpsMin: Math.min(...fps), calls: last.s.calls, triangles: last.s.triangles, geometries: last.s.geometries, textures: last.s.textures, activeChunks: last.s.activeChunks, cpuAvgMs: +avg(cpu).toFixed(3), cpuLastMs: last.c.cpu.last, cpuMaxMs: last.c.cpu.max, heapMB: +(heap / 1048576).toFixed(1), longTasksIdle: lt1, longTasksDrag5s: ltDrag, pathMisses: last.c.perf.pathMisses }
    const gpu = await ev(`(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER) })()`)
    report.metrics.gpu = gpu
    crit('AC17 real GPU (no SwiftShader)', !/swiftshader/i.test(gpu), gpu)
    crit('AC17 REST FPS >= 55 (Phase 3: 60)', report.metrics.perf.fpsAvg >= 55, report.metrics.perf.fpsAvg)
    crit('AC17 REST draw calls <= 49 (Phase 3: 48->49 w/ citizens)', report.metrics.perf.calls <= 49, report.metrics.perf.calls)
    crit('AC17 REST citizen CPU avg < 2 ms (Phase 3: 0.07-0.18)', report.metrics.perf.cpuAvgMs < 2, report.metrics.perf.cpuAvgMs)
    crit('AC17 REST long tasks == 0 (idle 5 s + drag 5 s)', lt1 === 0 && ltDrag.length === 0, { idle: lt1, drag: ltDrag })
  }
  // ---------------- reload keeps the same city (PAUSED) ----------------
  if (ph('reload')) {
    const grab = async () => { const o = {}; for (const c of REF.view.citizens) { const i = await D(`citizenInfo(${JSON.stringify(c.id)})`); o[c.id] = [i.current.x, i.current.z, i.tick] } const b = {}; for (const x of REF.view.buildings) { const p = await D(`screenPointOf(${JSON.stringify(x.id)})`); b[x.id] = p && [Math.round(p.x), Math.round(p.y)] } return { c: o, b, snap: await D('snapshot()') } }
    await open(`?world=${WID}`); await ready(); await sleep(500); const a = await grab()
    await open(`?world=${WID}`); await ready(); await sleep(500); const b = await grab()
    crit('AC18 reload (PAUSED) -> identical snapshot, citizen positions, building screen points', JSON.stringify(a) === JSON.stringify(b), { snap: a.snap })
  }
  // ---------------- invalid / unknown world, guidance, world switch ----------------
  if (ph('guidance')) {
    const guide = async (q, needle, name) => {
      await open(q); await sleep(1500)
      const t = await body(); const canvas = await ev(`document.querySelectorAll('canvas').length`)
      crit(name, t.includes(needle) && t.includes('월드를 선택하세요') && canvas === 0 && (await ev(`!!document.querySelector('input[aria-label="월드 ID"]')`)), t.slice(0, 120))
    }
    await guide('?world=not-a-uuid', '형식이 올바르지 않습니다', 'AC4 invalid ?world= -> guidance (invalid)')
    await guide('?world=11111111-2222-4333-8444-555555555555', 'WORLD_NOT_FOUND', 'AC4/AC16 unknown uuid -> guidance (WORLD_NOT_FOUND)')
    await guide('', '지정되지 않았습니다', 'AC4 no world -> guidance (missing)')
    await ev(`document.querySelector('input').focus()`)
    await send('Input.insertText', { text: WID })
    await sleep(200)
    await clickText('button', '열기')
    await ready()
    crit('AC4 guidance input + 열기 -> world loads', (await D('snapshot()')).worldId === WID && (await D('citizenStats()')).total === 100, await D('snapshot()'))
    await open(`?world=${WID}`); await sleep(120)
    const inflight = net.length
    await send('Page.navigate', { url: `${APP}/?world=11111111-2222-4333-8444-555555555555` }); await sleep(1500)
    const t = await body()
    crit('AC15 world switch mid-load -> new world state shown', t.includes('WORLD_NOT_FOUND'), { inflightReqs: inflight })
    report.metrics.abortedOnSwitch = net.filter((r) => r.failed && r.canceled).length
  }
  // ---------------- RUNNING state ----------------
  if (ph('running')) {
    await patchSim('PAUSED').catch(() => {})
    await open(`?world=${WID}`); await ready()
    const base = await D('snapshot()')
    await patchSim('RUNNING'); await sleep(4000)
    const srv = await J('/state')
    const txt0 = await ev(`document.querySelector('[data-testid=snapshot-tick]').innerText`)
    crit('AC6 RUNNING server: displayed tick stays at snapshot tick while server advances', srv.current_tick > base.as_of_tick && txt0 === `Tick ${base.as_of_tick} 기준 스냅샷`, { server: srv.current_tick, shown: txt0 })
    await clickText('button', '다시 불러오기'); await until(`window.__lcDebug.snapshot().as_of_tick > ${base.as_of_tick}`, 10000, 'new tick'); await sleep(600)
    const nets = apiNet('/view$'); const lastBody = await bodyOf(nets[nets.length - 1]); const snap = await D('snapshot()')
    const stNow = await D('stats()')
    crit('AC7 RUNNING refetch -> new as_of_tick/event_cursor exactly == /view response', snap.as_of_tick > base.as_of_tick && snap.as_of_tick === lastBody.as_of_tick && snap.event_cursor === lastBody.event_cursor, { base, snap, body: { t: lastBody.as_of_tick, c: lastBody.event_cursor } })
    const txt1 = await ev(`document.querySelector('[data-testid=snapshot-tick]').innerText`); const st1 = await ev(`document.querySelector('[data-testid=server-status]').innerText`)
    crit('AC6/16 display updated to new tick + RUNNING status', txt1 === `Tick ${snap.as_of_tick} 기준 스냅샷` && st1.includes('RUNNING'), { txt1, st1 })
    let okTick = 0
    for (const c of lastBody.citizens) if ((await D(`citizenInfo(${JSON.stringify(c.id)})`)).tick === snap.as_of_tick) okTick++
    crit('AC6 after RUNNING refetch all 100 citizens re-placed at new as_of_tick', okTick === 100, okTick)
    const mv = lastBody.citizens.filter((c) => c.movement)
    crit('AC12 new snapshot movers satisfy start_tick < as_of_tick <= arrival_tick', mv.every((c) => c.movement.start_tick < snap.as_of_tick && snap.as_of_tick <= c.movement.arrival_tick), mv.length)
    await clickText('aside button', '요약'); await sleep(1500)
    const t = await panel()
    crit('AC16 summary after refetch shows its own tick label', /Tick \d+ 기준/.test(t), t.match(/Tick \d+ 기준[^\n]*/)?.[0])
    crit('AC7 RUNNING refetch keeps Canvas/geometry (geometries stable, 1 citizen mesh)', stNow.geometries === (await D('stats()')).geometries && (await D('citizenMeshes()')) === 1, stNow.geometries)
    await patchSim('PAUSED')
    await sleep(300); await loadRef()
  }
  // ---------------- backend down ----------------
  if (!NO_KILL && ph('down')) {
    await open(`?world=${WID}`); await ready()
    await ev(`document.querySelector('canvas').__tag = 'orig'`)
    const g0 = (await D('stats()')).geometries; const snap0 = await D('snapshot()')
    quietErrors = true
    execSync('pkill -f "uvicorn app.main:app" || true'); await waitHealth(false)
    await clickText('button', '다시 불러오기')
    await until(`document.body.innerText.includes('새로고침 실패')`, 15000, 'refresh error')
    await raf2()
    crit('AC16 backend down + refetch -> error banner, old snapshot kept', (await D('snapshot()')).as_of_tick === snap0.as_of_tick, (await body()).match(/새로고침 실패[^\n]*/)?.[0])
    crit('AC16/15 backend down: Canvas not torn down (same element, geometries, citizen mesh)', (await ev(`document.querySelector('canvas').__tag`)) === 'orig' && (await D('stats()')).geometries === g0 && (await D('citizenMeshes()')) === 1, true)
    await shot('rest-backend-down.png')
    await open(`?world=${WID}`); await sleep(2000)
    const bt = await body()
    crit('AC16 cold load with backend down -> error state + retry button', bt.includes('월드를 불러오지 못했습니다') && bt.includes('다시 시도'), bt.slice(0, 160))
    spawn('sh', ['-c', `cd ${BACKEND_DIR} && exec uv run uvicorn app.main:app --port 8000 > /private/tmp/claude-501/uv2.log 2>&1`], { detached: true, stdio: 'ignore' }).unref()
    await waitHealth(true); await sleep(1500)
    await clickText('button', '다시 시도'); await ready()
    quietErrors = false
    crit('AC16 retry after backend restored -> world renders', (await D('snapshot()')).worldId === WID, await D('snapshot()'))
    await patchSim('PAUSED').catch(() => {})
  }
  crit('no unexpected console.error/exceptions (excluding deliberate outage phases)', report.errors.length === 0, report.errors.slice(0, 6))
}

let exitCode = 1
try { await main(); exitCode = Object.values(report.criteria).every((c) => c.pass) ? 0 : 1 }
catch (e) { report.errors.push('FATAL: ' + e.stack); crit('script completed', false, e.message) }
finally {
  try { ws?.close() } catch {}
  chrome?.kill('SIGKILL')
  await sleep(300)
  try { rmSync(profile, { recursive: true, force: true }) } catch {}
}
console.log(JSON.stringify(report, null, 2))
for (const [k, c] of Object.entries(report.criteria)) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${k}`)
console.log(exitCode === 0 ? 'RESULT: PASS' : 'RESULT: FAIL')
process.exit(exitCode)
