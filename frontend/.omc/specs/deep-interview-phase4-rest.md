# Deep Interview Spec: Frontend Phase 4 — REST API Integration

## Metadata
- Interview ID: lc-fe-phase4-rest-20261125
- Rounds: 1 (+ Round 0 topology; user supplied a detailed brief in Round 0)
- Final Ambiguity Score: 12%
- Type: brownfield
- Generated: 2026-11-25
- Threshold: 0.2
- Threshold Source: default
- Initial Context Summarized: yes (user brief preserved below verbatim in intent)
- Status: PASSED (pending approval)

## Clarity Breakdown
| Dimension | Score | Weight | Weighted |
|---|---|---|---|
| Goal | 0.92 | 0.35 | 0.322 |
| Constraints | 0.88 | 0.25 | 0.220 |
| Success Criteria | 0.85 | 0.25 | 0.2125 |
| Context | 0.83 | 0.15 | 0.1245 |
| **Ambiguity** | | | **12%** |

## Topology
| Component | Status | Coverage |
|---|---|---|
| ⓪ Docs | active | AC1 |
| ① REST data layer (DTO, runtime validation, mapper, API client, DataSource split Mock/REST, world + base URL config) | active | AC2–4 |
| ② World load: /view snapshot (as_of_tick, event_cursor), manual refetch; Snapshot vs Live separation | active | AC5–7 |
| ③ Map & chunks: /map + /chunks range queries wired to ChunkManager (fetch only needed chunks, dedupe, abort, cache/evict) | active | AC8–9 |
| ④ Buildings: backend buildings → renderer, selection + /buildings/{id} detail | active | AC10 |
| ⑤ Citizens: CitizenRead + movement → CitizenSystem/InstanceManager, positions at server tick, lazy A*, selection + /citizens/{id} | active | AC11–13 |
| ⑥ Companies & summary: list, detail, employees, /summary | active | AC14 |
| ⑦ Lifecycle & errors + verification | active | AC15–20 |

## Goal
Replace the Mock world with a real backend world (REST only) while preserving the Three.js rendering & performance architecture (ChunkManager, PathService, CitizenInstanceManager, InstancedMesh): load a world snapshot from `/view` (keeping `as_of_tick`, `event_cursor` for Phase 5), render backend terrain/roads/buildings/100 citizens/companies exactly as the server reports them at that tick, support manual refetch, world selection and clean lifecycle, and keep the Mock mode for dev/perf tests.

## Key Decisions
- **Snapshot vs Live separation (user, Round 1):** a `WorldSnapshot` (immutable result of one `/view` at `as_of_tick` + `event_cursor`) and a separate `LiveState` layer (Phase 4: empty/no-op interface; Phase 5: filled by SSE events after `event_cursor`). The renderer reads a merged view (snapshot ⊕ live). REST-only mode never advances server ticks locally: display time = `as_of_tick`; moving citizens are placed at their path position for `as_of_tick` (no self-motion). UI shows "Tick N 기준 스냅샷" + server status (RUNNING/PAUSED…) + a "다시 불러오기" button (refetch `/view`, swap snapshot atomically). No polling.
- **World selection (Round 1):** `?world=<uuid>`, else `VITE_WORLD_ID`; `?source=mock` → existing Mock mode; `VITE_API_BASE_URL` default `/api/v1` (existing Vite proxy → :8000); missing/invalid world → guidance screen with ID input. No POST /worlds UI.
- **Mapping facts (verified in backend/app/schemas/city.py & docs/03-architecture/07-rest-sse.md):** ChunkRead/BuildingRead/CitizenRead keys match frontend DTOs; CitizenRead adds `movement {from_building_id,to_building_id,start_tick,arrival_tick}` (only when MOVING; `start_tick < as_of_tick ≤ arrival_tick`) and `employment`; `current_activity` ∈ AT_HOME/MOVING/WORKING/SHOPPING (non-MOVING → idle at `current_building_id`); `/map` = 512×512, chunk 32, 16×16, `engine_area` {0,0,128,128}; Page{items,total,limit,offset,as_of_tick,event_cursor}; Runner advances `speed` ticks per 1000 ms (informational only in Phase 4).

## Constraints
- No changes to simulation_engine, backend, DB schema. No new state-management library (use existing TanStack Query + refs); no new deps (runtime validation hand-written type guards).
- Reuse ChunkManager, PathService, CitizenInstanceManager, InstancedMesh; mock generator/mock engine must not mix into REST mode (REST mode never calls generateWorld / MockEngine / travelTicks).
- Do not invent APIs/fields; do not generate buildings/positions/movements/arrival ticks in the frontend in REST mode.
- Never present data from different ticks as one synchronized state (each response carries its `as_of_tick`; show/guard mismatches).
- API errors must not recreate rendering resources needlessly.
- No SSE implementation (Phase 5); no 3D design changes (Phase 6). Docs updated first; `.omc` only at frontend root; no git commits.

## Acceptance Criteria
- [ ] AC1 Docs (phase doc for Frontend Phase 4, 04-map-rendering/03-citizen/frontend-convention as needed, CLAUDE.md frontend status) updated first: Snapshot/Live split, data source modes, REST-only time rule.
- [ ] AC2 TS DTOs + runtime guards for every used response (MapMeta, Chunk, Building(+Detail), Citizen(+Detail, Movement, Employment), Company(+Detail), Page, WorldView, WorldState, Summary); guard failure → clear error, no render teardown.
- [ ] AC3 DataSource interface with Mock and REST implementations; selection via `?source=mock`; REST mode imports nothing from mock generator/engine at runtime (test).
- [ ] AC4 Config: `?world=` > `VITE_WORLD_ID`; `VITE_API_BASE_URL` default `/api/v1`; invalid UUID / 404 WORLD_NOT_FOUND → guidance screen with input.
- [ ] AC5 Initial load from `/view`; `as_of_tick` and `event_cursor` stored exactly (debug hook exposes them).
- [ ] AC6 REST mode: displayed tick == `as_of_tick`, no local tick advance; moving citizen rendered at path position for `as_of_tick`.
- [ ] AC7 "다시 불러오기" refetches `/view`, replaces snapshot atomically, renderer resources reused (no ChunkManager/InstancedMesh recreation when world unchanged).
- [ ] AC8 `/map` drives map size/chunk grid (512×512, 32×32 chunks maintained).
- [ ] AC9 Chunks fetched via `/chunks` range queries for needed (visible+ring) chunks only; in-flight dedupe, abort on world change/leave, cache with eviction; terrain/road from backend only.
- [ ] AC10 Building render coordinates == backend tile_x/tile_y/width/height; building click → `/buildings/{id}` detail (company_ids, household_count) shown.
- [ ] AC11 100 real citizens rendered & selectable; citizen click → `/citizens/{id}` detail matches REST.
- [ ] AC12 Moving citizen position consistent with server tick (start/arrival/movement + as_of_tick); A* only for visible moving citizens; no mock-generated movements.
- [ ] AC13 Non-moving citizens at their `current_building_id` entrance.
- [ ] AC14 Companies list/detail/employees and `/summary` shown from real API; nothing fabricated.
- [ ] AC15 World change / page leave: abort requests, dispose render resources, no leaks (geometry count & heap stable over repeated world switch / refetch).
- [ ] AC16 Loading, empty, server error, invalid world states handled; tick-mismatch between responses flagged.
- [ ] AC17 No Phase 2–3 performance regression (draw calls, FPS, long tasks vs Phase 3 table; Mock mode perf table still passes).
- [ ] AC18 Browser integration test against a real Uvicorn backend + PostgreSQL (create a world via backend API in the test setup only), headless CDP: map/buildings/citizens counts & coordinates match REST, selection details match, refetch works, refresh shows same city.
- [ ] AC19 `yarn typecheck`, `lint`, `test`, `build` pass.
- [ ] AC20 Final report: changed files, per-API test results, initial load time, FPS, draw calls, memory, remaining risks.

## Non-Goals
SSE/live updates (Phase 5), polling, POST /worlds UI, simulation control UI beyond display, 3D redesign (Phase 6), backend/engine/DB changes.

## Assumptions & Risks
| Item | Resolution |
|---|---|
| No GET /worlds list | `?world=`/env + input screen |
| Runner tick speed ≠ mock | REST mode doesn't advance time; documented |
| activity enum differs | non-MOVING ⇒ idle at current building |
| buildings only in engine_area 128×128 | rendered as given; rest of map terrain/roads only |
| `/view` returns all citizens/buildings (100 / few hundred) | fine for MVP; chunked building fetch not required (buildings may come from /view) |
| Integration test needs DB | test setup creates world via backend `POST /worlds`; test-only, not UI |

## Ontology
WorldSnapshot(as_of_tick, event_cursor, world state, citizens, buildings, companies) · LiveState(Phase 5) · DataSource(Mock|REST) · ApiClient · MapMeta · Chunk · Building · Citizen(+Movement, Employment) · Company · Summary · ChunkManager · CitizenSystem · PathService.
