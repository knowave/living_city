# Phase 4 (REST) integration contract — W1 data layer → W2/W3/W4

All code in `src/api/`. DTO keys are backend snake_case 1:1 (backend/app/schemas/city.py, world.py). Never add fields.

## Files and exports

| File | Exports |
|---|---|
| `src/api/types.ts` | DTOs: `MapMetaDTO`, `EngineAreaDTO`, `ChunkDTO`, `BuildingDTO`, `BuildingDetailDTO`, `CitizenDTO`, `CitizenReadDTO`, `CitizenDetailDTO`, `MovementDTO`, `EmploymentDTO`, `CompanyDTO`, `CompanyDetailDTO`, `PageDTO<T>`, `PolicyDTO`, `RunnerStatusDTO`, `WorldStateDTO`, `WorldViewDTO`, `SummaryDTO`, `MetricDTO`, `CompanyCountsDTO`; `ChunkRange`, `PageParams`; enums `WORLD_STATUSES`/`WorldStatus`, `COMPANY_STATUSES`/`CompanyStatus`, `RUNNER_STATES`/`RunnerState` |
| `src/api/guards.ts` | one guard per response: `mapMetaGuard`, `chunkListGuard`, `buildingDetailGuard`, `citizenDetailGuard`, `citizenPageGuard`, `companyDetailGuard`, `companyPageGuard`, `worldStateGuard`, `worldViewGuard`, `summaryGuard` (+ item guards). Type `Guard<T>` = `(v, path) => string \| null` |
| `src/api/client.ts` | `createApiClient(baseUrl, fetchFn?) : ApiClient`, `ApiError {status, code, message, details}`, `ClientErrorCode`, `isAbortError(e)` |
| `src/api/config.ts` | `resolveConfig(search, env) : AppConfig`, `loadConfig()`, `isUuid`, `DEFAULT_API_BASE_URL` |
| `src/api/snapshot.ts` | `WorldSnapshot`, `toSnapshot`, `LiveState`, `emptyLiveState(snapshot)` |
| `src/api/dataSource.ts` | `DataSource` interface, `createDataSource(config) : Promise<DataSource>` |
| `src/api/restDataSource.ts` | `RestDataSource` (REST only, no mock imports — test-enforced) |
| `src/api/mockDataSource.ts` | `MockDataSource` (dynamic-imported only, never import it statically from app code) |

## Startup

```ts
const config = loadConfig()          // ?source=mock | ?world= > VITE_WORLD_ID | VITE_API_BASE_URL (default /api/v1)
if (config.source === 'rest' && config.worldId === null) {
  // guidance screen: config.worldError is 'missing' | 'invalid', config.raw = rejected value
} else {
  const ds = await createDataSource(config)   // DataSource
}
```
World switch from the guidance input: put the id in `?world=` (or validate with `isUuid`) and build a new config/DataSource.

## DataSource

```ts
interface DataSource {
  kind: 'mock' | 'rest'; worldId: string
  getMapMeta(signal?): Promise<MapMetaDTO>
  getChunks(range: ChunkRange, signal?): Promise<ChunkDTO[]>      // inclusive CHUNK coords
  getView(signal?): Promise<WorldSnapshot>
  getBuilding(id, signal?): Promise<BuildingDetailDTO>
  getCitizen(id, signal?): Promise<CitizenDetailDTO>
  getCompanies(page?: {limit?, offset?}, signal?): Promise<PageDTO<CompanyDTO>>
  getCompany(id, signal?): Promise<CompanyDetailDTO>
  getCompanyEmployees(id, page?, signal?): Promise<PageDTO<CitizenReadDTO>>
  getSummary(signal?): Promise<SummaryDTO>
}
```
- Rejections: `ApiError`, or the raw `AbortError` when `signal` aborted (check `isAbortError(e)` and ignore it).
- `ApiError.code`: backend code passes through (`WORLD_NOT_FOUND`, `BUILDING_NOT_FOUND`, `CITIZEN_NOT_FOUND`, `COMPANY_NOT_FOUND`, `VALIDATION_ERROR` with `details`), or client codes `NETWORK_ERROR` (status 0), `HTTP_ERROR` (non-2xx without backend body), `INVALID_RESPONSE` (not JSON / guard failure; message carries the path, e.g. `$.citizens[3].movement.start_tick: expected integer`), `NOT_SUPPORTED` (mock only: `getSummary`).
- Every resolved value already passed its guard. Do not re-validate shapes; do not catch-and-rethrow into React render.
- Page params: backend `limit` 1..500 (default 100), `offset` >= 0.

## W2 — map / ChunkManager

- `getMapMeta()` → `width/height` (512), `chunk_size` (32), `chunks_x/chunks_y` (16), `engine_area` {0,0,128,128}. Assert `chunk_size === CHUNK_SIZE` and `chunks_x === CHUNKS_PER_SIDE` (render/map/types.ts) instead of changing those constants; mismatch → show error.
- Chunks: `getChunks({x_min, x_max, y_min, y_max}, signal)` — **chunk coordinates, inclusive** (not tiles). Omitted range = all 256; always pass one. Suggested: take the missing keys of `ChunkSets.active` (visible + ring), request their bounding rectangle (or one row-range per contiguous span), then convert each item with the existing `toChunk(dto, onUnknown)` from `render/map/mapper.ts` and insert into `city.chunks` by `chunkKey`.
- Dedupe: keep an in-flight `Map<ChunkKey, Promise>`; never request a key that is cached or in flight. One `AbortController` per world; abort it on world change/unmount. Evict outside active+ring with a cap.
- Buildings come from the snapshot (`snapshot.buildings`, BuildingDTO), not from chunks: `toCityMap({ chunks: [], buildings: [...snapshot.buildings] })` gives `buildingById`/`buildingsByChunk`; fill `chunks` lazily. `/buildings` list endpoint is not in the DataSource (not needed: /view returns all buildings).
- Building click → `getBuilding(id, signal)` → `company_ids`, `household_count` (BuildingDetailDTO has no `as_of_tick`).

## W3 — citizens

- `snapshot.citizens: readonly CitizenReadDTO[]`. `CitizenReadDTO extends CitizenDTO`, so the existing `toCitizen(dto)` works unchanged (extra `movement`/`employment` are ignored by it).
- Moving: `dto.movement` non-null only when `current_activity === 'MOVING'`; guarantee `start_tick < snapshot.as_of_tick <= arrival_tick`. Convert with existing `toMovementEvent({ citizen_id: dto.id, ...dto.movement })`. Position = path position at `snapshot.as_of_tick` (fixed; no SimClock advance in REST mode).
- Non-moving: backend activities are `AT_HOME` / `WORKING` / `SHOPPING` (not mock `IDLE`) → idle at `current_building_id` entrance. `toCitizen`'s default `onUnknown` will warn once for these; pass a no-op or extend the known list in render code.
- REST mode must not construct `MockEngine`, call `generateCitizens` or `travelTicks`. `CitizenSystem.ts` currently imports `mock/mockEngine` statically — W3 must move that behind the Mock path so the REST runtime graph stays clean.
- Citizen click → `getCitizen(id, signal)` → `CitizenDetailDTO` (has own `as_of_tick`, `event_cursor`).

## W4 — UI / scene / lifecycle

- Snapshot: `await ds.getView(signal)` → `WorldSnapshot` (frozen; `as_of_tick`, `event_cursor`, `world`, `citizens`, `buildings`, `companies`, `worldId`). Show "Tick {as_of_tick} 기준 스냅샷" + `world.status` (+ `world.runner?.state`, `world.speed` as info only).
- Live: `emptyLiveState(snapshot)` → `{ eventCursor }`. No-op in Phase 4; Phase 5 SSE resumes after `eventCursor`. Do not write SSE/polling code.
- "다시 불러오기": call `getView` again, then swap the snapshot reference in one step (ref + single setState). Keep ChunkManager/InstancedMesh if `snapshot.worldId` is unchanged.
- Tick mismatch (AC16): detail/page/summary responses carry their own `as_of_tick`; compare with `snapshot.as_of_tick` and show a "Tick N 기준" label / warning when they differ. Never merge them into the snapshot.
- Companies/summary: `getCompanies()`, `getCompany(id)`, `getCompanyEmployees(id, page)`, `getSummary()`. `metric_value` is a decimal **string** (backend Decimal) — display as-is or `Number()` for display only. Money fields are integers.
- TanStack Query: put `signal` from the query function context into DataSource calls; key everything by `ds.worldId`.
- Errors: `ApiError` with `code === 'WORLD_NOT_FOUND'` → guidance screen; others → error panel. Never tear down render resources on an API error.
- Debug hook (AC5): expose `snapshot.as_of_tick` and `snapshot.event_cursor` exactly as stored.

## Must not

- Import `mockDataSource`, `render/map/generator`, `render/citizens/mock/*` from any module reachable statically in REST mode (test: `src/api/dataSource.test.ts` walks `restDataSource.ts`/`dataSource.ts`; add your new REST entry modules to that list).
- Generate buildings, positions, movements or arrival ticks in REST mode.
- Edit DTO/guard keys without the backend schema changing (test: `guards.test.ts` compares Chunk/Building/Citizen/Company keys to `backend/app/schemas/city.py`).
- Add dependencies, touch backend/engine/DB.
