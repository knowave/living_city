# Deep Interview 스펙: Backend Phase 4 — SSE Event Streaming

## 메타데이터
- Interview ID: sse-phase4-20261125
- 라운드: 3 (+ Round 0 범위 확인)
- 최종 모호도: 15%
- 유형: brownfield
- 생성: 2026-11-25
- 기준선: 0.2 (출처: default)
- 초기 맥락 요약: 예
- 상태: PASSED, 승인 대기(pending approval)

## 명확도
| 항목 | 점수 | 가중치 | 반영값 |
|---|---|---|---|
| 목표 | 0.90 | 0.35 | 0.315 |
| 제약 | 0.82 | 0.25 | 0.205 |
| 성공 기준 | 0.80 | 0.25 | 0.200 |
| 맥락 | 0.85 | 0.15 | 0.128 |
| **모호도** | | | **0.15** |

## 범위(Topology)
| 단위 | 상태 | 내용 | 다루는 기준 |
|---|---|---|---|
| SSE 계약·엔드포인트 | active | `GET /worlds/{id}/events`, 커서, 메시지 형식, 헤더, 검증, 재동기화, docs | AC 1–9 |
| Polling 전달 | active | 짧은 세션 조회, 배치 따라잡기, Heartbeat, 정리 | AC 10–15 |
| 통합·성능 검증 | active | 필수 테스트 10개, uvicorn, 지연, PG 부하, 멀티 프로세스 | AC 16–22 |

## 목표
DB에 커밋된 `world_events`를 World별 `sequence` 오름차순으로 SSE로 전달한다. 클라이언트가 마지막으로 확인한 sequence(REST `event_cursor` 또는 `Last-Event-ID`) 다음부터 누락·중복 없이 재생하고, 이어서 새 이벤트를 계속 전달한다. 다른 프로세스의 Runner가 커밋한 이벤트도 같은 방식으로 전달한다.

## 제약
- Simulation Engine, 14개 Entity, 기존 DB Schema는 변경하지 않는다. 이벤트 payload도 수정하지 않는다(DB의 `payload`를 그대로 보낸다).
- 메시지 브로커(Redis, Kafka, RabbitMQ)를 추가하지 않는다. LISTEN/NOTIFY는 구현하지 않는다(후속 검토 대상).
- 이미 COMMIT된 행만 조회한다(별도 읽기 세션 → 다른 트랜잭션의 미커밋 행은 보이지 않음).
- SSE 연결이 유지되는 동안 DB 연결이나 트랜잭션을 계속 잡고 있지 않는다. 조회 1회마다 세션을 열고 바로 닫는다.
- SSE 전송 실패는 Tick 트랜잭션과 무관하다. 읽기 전용이므로 커밋된 Tick을 되돌리지 않는다.
- Frontend는 수정하지 않는다.
- `world_events` 보관 정책(삭제하지 않음)과 Snapshot 정리 정책(`world_snapshots`만 정리)을 섞지 않는다.
- 계층 규칙을 따른다: controller(한 줄 핸들러) → use case ABC ← service → repository ABC ← SQL 구현. 조립은 `app/api/deps.py`에서만 한다.
- 인증은 하지 않는다(사용자 결정, 인증 TBD). 연결을 열기 전에 World 존재 여부를 확인하는 자리를 두고, 권한 검사는 인증이 정해진 뒤 그 자리에 추가한다.
- 설정값: `SSE_POLL_INTERVAL_MS=500`, `SSE_BATCH_SIZE=500`, `SSE_HEARTBEAT_INTERVAL_MS=15000`, `SSE_RETRY_MS=3000`.

## 제외
- 인증과 권한 모델
- World별 공유 Poller, LISTEN/NOTIFY(측정 결과를 보고 후속 검토)
- frontend EventSource 연동
- 이벤트를 새로 만들거나 payload를 바꾸는 일
- 이벤트 보관·삭제 정책

## 수용 기준
### SSE 계약
- [ ] 1. `GET /api/v1/worlds/{world_id}/events`는 `text/event-stream`으로 응답한다(FastAPI 0.162.4 `fastapi.sse.EventSourceResponse` 사용).
- [ ] 2. 커서 결정 순서는 `Last-Event-ID` 헤더 → `after` 쿼리다. 둘 다 없으면 422 `VALIDATION_ERROR`를 돌려준다. 연결 시점의 최댓값으로 대신하지 않는다.
- [ ] 3. 커서가 음수이거나 정수가 아니면 422 `VALIDATION_ERROR`를 돌려준다.
- [ ] 4. 없는 World면 스트림을 열기 전에 404 `WORLD_NOT_FOUND`를 돌려준다.
- [ ] 5. 커서가 현재 `max(sequence)`보다 크면 스트림을 열기 전에 409 `EVENT_CURSOR_AHEAD`와 `details.current_cursor`를 돌려준다(클라이언트는 `/view`로 재동기화).
- [ ] 6. 메시지 형식은 `id: <sequence>`, `event: <type>`, `data: {"sequence","tick","type","payload","schema_version"}`(JSON 한 줄)이다.
- [ ] 7. 스트림 시작 시 `retry: 3000`을 보낸다.
- [ ] 8. 응답 헤더는 `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`다.
- [ ] 9. docs(`07-rest-sse.md` §9.2, `05-data-flow.md`, `05-api-convention.md`, 구현 상태 문구, CLAUDE.md backend 행)를 코드보다 먼저 갱신한다.

### Polling 전달
- [ ] 10. 반복 순서: `sequence > cursor ORDER BY sequence LIMIT 500` 조회 → 순서대로 전송 → cursor = 마지막 전송 sequence. 결과가 500개면 대기 없이 다시 조회하고(따라잡기), 그보다 적으면 500ms 대기한다.
- [ ] 11. 조회 1회마다 새 세션을 열고 닫는다(sync 조회는 `asyncio.to_thread`). 유휴 상태에서 SSE가 잡고 있는 PG 연결은 0이다.
- [ ] 12. 마지막 전송 후 15초 동안 보낼 이벤트가 없으면 Heartbeat 주석(`: ping` 계열, id 없음)을 보낸다. Heartbeat는 cursor와 `Last-Event-ID`를 바꾸지 않는다.
- [ ] 13. 클라이언트 연결 해제나 요청 취소 시 생성기가 종료되고 세션이 남지 않는다.
- [ ] 14. 서버 종료(lifespan shutdown) 시 열린 스트림을 모두 끝내 graceful shutdown이 막히지 않는다.
- [ ] 15. World 상태(RUNNING, PAUSED, FAILED, ARCHIVED)와 관계없이 스트림을 유지한다. 새 이벤트가 없으면 Heartbeat만 보낸다.

### 테스트·검증
- [ ] 16. 필수 테스트 1–9(아래)가 실제 PG 통합 테스트로 통과한다.
  1. `/view`의 `event_cursor` 이후 이벤트를 모두 받는다.
  2. `/view` 응답 뒤 SSE 연결 전에 커밋된 이벤트(예: 5개)를 재생한다.
  3. `Last-Event-ID`로 재연결하면 그다음 sequence부터 받는다.
  4. ROLLBACK된 Tick(엔진 실패 주입)의 이벤트는 받지 않는다.
  5. x16 Runner로 연속 생성해도 순서와 데이터가 DB와 같다.
  6. 같은 World를 여러 클라이언트가 구독해도 모두 같은 순서로 받는다.
  7. 다른 프로세스가 커밋한 이벤트도 받는다.
  8. 연결 해제 후 세션과 task가 회수된다.
  9. Heartbeat가 sequence를 바꾸지 않는다.
- [ ] 17. 기존 테스트 217개가 모두 통과한다(필수 10).
- [ ] 18. 실제 uvicorn 서버로 시나리오를 검증한다. 프로세스 A는 Runner를 켜고(`RUNNER_ENABLED=true`), 프로세스 B는 Runner를 끄고(`false`) SSE만 서비스한다. 둘은 같은 DB를 쓴다.
- [ ] 19. x1, x4, x16에서 전달 지연(커밋부터 수신까지)의 p95가 1000ms 이하다. 평균, p50, p95, 최댓값을 기록한다.
- [ ] 20. 동시 1, 10, 50개 연결에서 `pg_stat_activity`의 연결 수가 풀 크기를 넘지 않는다. 유휴 연결 점유는 0이다.
- [ ] 21. 초당 조회 수와 조회 1회 평균 시간을 기록한다(합격 기준이 아니라 기록).
- [ ] 22. 재연결 시나리오에서 받은 sequence가 DB와 1:1로 일치한다(누락 0, 중복 0, 오름차순).

## 드러난 가정과 결정
| 가정 | 확인 방법 | 결정 |
|---|---|---|
| 권한 검사 | `05-api-convention.md:38`의 인증 TBD | 인증 없이 진행하고 검사 자리만 둔다(R1) |
| 커서가 없을 때 | 연결 시점 기준 전달 금지 요구 | 422(R2) |
| 앞선 커서 | 200 스트림 안의 resync는 재연결 반복 위험 | 스트림 전 409 + `current_cursor`(R2) |
| 성공 기준 | 이전 Phase의 p95 방식 | p95 ≤ 1s, 유휴 연결 0, 누락·중복 0(R3) |
| 가정 A1 | sequence는 엔진이 World마다 빈틈없이 부여하고, 쓰기는 worlds 행 잠금으로 직렬화됨 | 커서보다 작은 sequence가 나중에 커밋되는 일이 없으므로 `> cursor` 조회만으로 누락이 없다 |
| 가정 A2 | 엔진이 이벤트 8종을 생성(status.changed, policy.updated 포함) | backend는 이벤트를 따로 만들지 않는다 |
| 가정 A3 | `fastapi.sse` 사용 가능(0.162.4) | StreamingResponse 대신 EventSourceResponse를 쓴다. 단, 헤더·Heartbeat는 직접 제어할 수 있는 범위에서 설정한다 |
| 가정 A4 | 기존 `SessionLocal` 풀 사용 | SSE 전용 엔진을 만들지 않는다 |

## 기술 맥락
- `app/models/world_event.py`: `(world_id, sequence)` 유니크, `payload` JSONB, `schema_version`.
- `WorldEventRepository.max_sequence`(`app/repositories/interfaces.py:126`)에 `list_after(world_id, after, limit)`를 추가한다.
- `event_cursor`는 REPEATABLE READ에서 읽은 `max_sequence` 값이다(`city_query_service.py`).
- Runner는 `app/runner/`에 있고, lifespan은 `app/main.py`, 조립은 `app/api/deps.py`(`world_use_case_scope` 패턴: 주기마다 새 세션)에서 한다.
- 테스트 conftest는 `RUNNER_ENABLED=false`로 설정한다. 통합 테스트는 `tests/integration/`(실제 PG 임시 DB)에 있다.

## 핵심 개념
| 개념 | 유형 | 필드 | 관계 |
|---|---|---|---|
| WorldEvent | 핵심 | sequence, tick, type, payload, schema_version | World가 여러 개를 가짐 |
| EventCursor | 핵심 | 값(sequence), 출처(after, Last-Event-ID) | REST `event_cursor`에서 시작 |
| SseStream | 보조 | cursor, 마지막 전송 시각 | WorldEvent를 조회해 전송 |
| Heartbeat | 보조 | 주석 줄 | cursor를 바꾸지 않음 |
| PollConfig | 보조 | interval 500, batch 500, heartbeat 15s, retry 3s | 설정값 |

## 인터뷰 기록
- R0: 범위 3개 단위 → 맞음
- R1: 권한 → 인증 없이, 나중에 추가
- R2: 재동기화 → 형식 오류 422, 앞선 커서 409 + current_cursor, 커서 없음 422, Last-Event-ID 우선
- R3: 합격 기준 → p95 ≤ 1s, 유휴 PG 연결 0, 부하는 기록, 누락·중복 0
