# Phase 7 — Frontend REST 연동 (Frontend Phase 4)
> 원본: 없음 (frontend REST 연동 인터뷰 스펙). 로드맵 "Phase 5. REST 및 SSE 통합" 중 REST 조회 부분을 frontend 쪽에서 먼저 구현한다. 번호는 기존 backend phase 문서(phase-04~06)와 겹치지 않도록 파일명만 07로 둔다.

## 목표
Mock 세계를 실제 backend 세계(REST만 사용)로 대체한다. Phase 2~3의 렌더링·성능 구조(ChunkManager, PathService, CitizenInstanceManager, InstancedMesh)는 유지한다. `/view` 한 번으로 받은 스냅샷을 `as_of_tick` 기준 그대로 그리고, 수동 다시 불러오기와 정리(lifecycle)를 지원한다. Mock 모드는 개발·성능 시험용으로 남긴다.

## 범위
- REST 조회: `/view`, `/map`, `/chunks`(범위 조회), `/buildings/{id}`, `/citizens/{id}`, 기업 목록·상세·직원, `/summary`. API 계약은 [07-rest-sse](../03-architecture/07-rest-sse.md)를 따른다(이 phase에서 수정하지 않는다).
- 지형·도로는 `/map` + `/chunks`, 건물·시민·기업은 `/view`와 상세 조회에서 온 값만 쓴다.
- 신뢰 경계: 응답마다 타입 가드로 런타임 검증한다. 새 의존성은 추가하지 않는다.

## 제외
- SSE 실시간 갱신과 폴링: 다음 phase.
- 3D 디자인 변경: 이후 phase.
- `POST /worlds` UI, 시뮬레이션 제어 UI(표시만 한다).
- backend, simulation_engine, DB 스키마 변경.

## 결정
- **Snapshot / Live State 분리**: `WorldSnapshot`은 `/view` 1회 응답(`as_of_tick`, `event_cursor` 포함)의 불변 결과다. `LiveState`는 별도 계층이며 이 phase에서는 빈 인터페이스(no-op)다. 다음 phase에서 `event_cursor` 이후 SSE 이벤트가 채운다. 렌더러는 둘을 합친 뷰를 읽는다.
- **REST 모드는 Tick을 진행하지 않는다**: 표시 시각은 `as_of_tick`이다. 이동 중 시민은 `as_of_tick` 시점의 경로 위치에 놓고 스스로 움직이지 않는다. UI에 "Tick N 기준 스냅샷"과 서버 상태(RUNNING/PAUSED 등)를 보이고, "다시 불러오기" 버튼이 `/view`를 다시 받아 스냅샷을 원자적으로 교체한다. 폴링은 없다. 서로 다른 Tick 응답을 한 상태로 합쳐 보여주지 않으며, 불일치는 감지해 표시한다.
- **DataSource**: `Mock | REST` 구현을 두고 `?source=mock`이면 Mock, 아니면 REST다. REST 모드는 mock 생성기와 Mock 엔진을 런타임에 import하지 않으며 `generateWorld`, `MockEngine`, `travelTicks`를 호출하지 않는다.
- **설정**: 세계 ID는 `?world=<uuid>`가 `VITE_WORLD_ID`보다 우선한다. `VITE_API_BASE_URL` 기본값은 `/api/v1`(Vite 프록시 → :8000). 세계 ID가 없거나 잘못되었거나 `WORLD_NOT_FOUND`면 ID 입력 안내 화면을 보인다.
- **활동 매핑**: `current_activity`가 `AT_HOME`/`WORKING`/`SHOPPING`이면 idle로 `current_building_id` 입구에 둔다. `MOVING`이면 `movement{from_building_id,to_building_id,start_tick,arrival_tick}`(`start_tick < as_of_tick ≤ arrival_tick`)로 경로 위치를 계산한다. frontend는 건물·위치·이동·도착 Tick을 만들어내지 않는다.
- **Runner 속도는 표시 정보다**: 실제 Runner는 `RUNNER_TICK_INTERVAL_MS`(1000 ms)마다 `speed` Tick을 진행한다. Phase 3의 Mock 1 Tick = 10초 규칙은 Mock 전용이며 REST 모드는 이를 흉내 내지 않는다.
- 상태 관리는 기존 TanStack Query와 ref를 쓴다. 새 상태 라이브러리는 추가하지 않는다. API 오류가 렌더 자원(ChunkManager, InstancedMesh)을 다시 만들게 하지 않는다.

## 완료 기준
- 문서(이 문서, 04-map-rendering, 03-citizen, frontend-convention, CLAUDE.md)를 코드보다 먼저 갱신했다.
- 사용하는 모든 응답에 DTO와 런타임 가드가 있고, 가드 실패는 렌더 해체 없이 명확한 오류로 보인다.
- DataSource가 Mock/REST로 나뉘고, REST 모드가 mock 코드를 import하지 않음을 테스트한다.
- `/view`에서 초기 로드하고 `as_of_tick`, `event_cursor`를 그대로 보관한다. 표시 Tick은 `as_of_tick`이다.
- "다시 불러오기"가 스냅샷을 원자적으로 교체하고 ChunkManager/InstancedMesh를 재생성하지 않는다.
- `/map`이 512×512, 32×32 Chunk 격자를 정하고, Chunk는 필요한 범위만 `/chunks`로 받는다(중복 요청 합치기, abort, 캐시 evict).
- 건물 좌표는 backend `tile_x/tile_y/width/height`와 같고, 클릭 시 건물 상세가 보인다.
- 실제 시민 100명이 렌더·선택되고 상세가 REST와 일치한다. 이동 중 시민 위치는 서버 Tick과 일관되고 A*는 보이는 이동 시민에만 쓴다. 정지 시민은 `current_building_id` 입구에 있다.
- 기업 목록·상세·직원과 `/summary`를 실제 API로 보인다.
- 세계 변경·페이지 이탈 시 요청을 abort하고 자원을 해제한다(반복 전환·새로고침에도 geometry 수와 heap 안정). 로딩·빈 상태·서버 오류·잘못된 세계를 처리한다.
- Phase 2~3 대비 성능 회귀가 없다(Mock 성능 표 유지).
- 실제 Uvicorn + PostgreSQL backend에 대한 브라우저 통합 테스트(세계 생성은 테스트 setup에서만)로 개수·좌표·상세·다시 불러오기를 확인한다.
- `yarn typecheck`, `lint`, `test`, `build`가 통과한다.
