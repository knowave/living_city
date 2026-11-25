## 핸드오프: team-plan → team-exec (sse)

- **결정**: 스펙 `backend/.omc/specs/deep-interview-sse.md`(가정 A1–A4 승인). 순서: W1 docs → [W2 구현] → W3 통합·성능 테스트(W2 완료 후).
- **거절**: 연결 시점 max로 시작, 200 스트림 안 resync 이벤트, 공유 Poller·LISTEN/NOTIFY, 인증, SSE 전용 DB 엔진, `fastapi.sse._PING_INTERVAL` 몽키패치.
- **위험**:
  - EventSourceResponse는 엔드포인트 자체가 generator라서 404·409·422를 dependency에서 끝내야 한다(스트림이 시작된 뒤에는 상태 코드를 바꿀 수 없다).
  - uvicorn 기본 graceful shutdown은 열린 스트림이 끝날 때까지 기다린다 → `--timeout-graceful-shutdown`.
  - 연결 해제 시 `to_thread` 안의 DB 조회는 취소되지 않고 끝까지 돈다. 그래도 `with` 블록이 세션을 닫는다.
- **남은 것**: 공유 Poller·LISTEN/NOTIFY 검토(측정 결과 기준), frontend EventSource 연동, 인증.

# 공유 계약

## 설정 (`app/core/config.py`)
`SSE_POLL_INTERVAL_MS: int = 500`, `SSE_BATCH_SIZE: int = 500`, `SSE_HEARTBEAT_INTERVAL_MS: int = 15000`, `SSE_RETRY_MS: int = 3000`.

## 스키마 (`app/schemas/event.py` 새 파일)
`WorldEventRead(BaseModel)`: `sequence: int, tick: int, type: str, payload: dict, schema_version: int` — SSE `data`는 이 모델의 JSON. payload는 DB 값을 그대로 쓴다.

## Repository (`app/repositories/interfaces.py` + SQL + fake)
`WorldEventRepository.list_after(world_id: UUID, after: int, limit: int) -> list[WorldEventRead]`: `sequence > after ORDER BY sequence ASC LIMIT limit`.

## Use case (`app/usecases/events.py`) / Service (`app/services/event_service.py`)
```python
class EventStreamUseCase(ABC):
    def open_cursor(self, world_id: UUID, cursor: int) -> int:
        """World 없음 → NotFoundError WORLD_NOT_FOUND. cursor > max_sequence → ConflictError
        EVENT_CURSOR_AHEAD(details={"current_cursor": max}). 통과하면 cursor 반환."""
    def list_after(self, world_id: UUID, after: int, limit: int) -> list[WorldEventRead]: ...
```
`EventStreamService(uow)`가 구현한다. 둘 다 읽기 전용이고, 호출이 끝나면 세션을 닫는다(scope가 닫음).

## 조립 (`app/api/deps.py`)
- `event_use_case_scope()`: contextmanager. `SessionLocal()` → `EventStreamService(SqlAlchemyUnitOfWork(db, ...))`. 호출할 때마다 새 세션을 연다.
- `get_event_scope() -> Callable[[], ContextManager[EventStreamUseCase]]`: 위 scope를 돌려주는 dependency. 테스트는 `app.dependency_overrides`로 테스트 DB용 scope를 넣는다.

## SSE 루프 (`app/api/sse.py` 새 파일, fastapi.sse만 사용, services·sqlalchemy import 금지)
`async def stream_events(scope, world_id, cursor, *, poll_ms, batch, heartbeat_ms, retry_ms) -> AsyncIterator[ServerSentEvent]`:
1. 처음에 `ServerSentEvent(retry=retry_ms, comment="connected")` 한 번.
2. 반복: `rows = await asyncio.to_thread(_fetch)`(`_fetch`는 `with scope() as uc: return uc.list_after(...)`) → 각 row를 `ServerSentEvent(id=str(seq), event=type, raw_data=row.model_dump_json())`로 보내고 cursor = row.sequence → `len(rows) == batch`면 바로 다시 조회 → 아니면 마지막 전송(이벤트·heartbeat) 후 `heartbeat_ms`가 지났을 때 `ServerSentEvent(comment="ping")`(id 없음) → `await asyncio.sleep(poll_ms/1000)`.
3. 조회 예외(DB 장애)는 로그를 남기고 다음 주기에 다시 시도한다. 스트림은 유지한다.
4. `finally`에서 활성 스트림 카운터를 줄인다. 모듈 함수 `active_streams() -> int`를 테스트와 측정에 쓴다.

## 엔드포인트 (`app/api/v1/endpoints/worlds.py` 또는 `events.py`)
- `GET /worlds/{world_id}/events`, `response_class=EventSourceResponse`.
- 커서 dependency: `Last-Event-ID` 헤더(정수 문자열, ≥0) → `after` 쿼리(`int`, ge=0) 순서. 둘 다 없거나 형식 오류면 422 `VALIDATION_ERROR`(기존 에러 envelope 형식). 이어서 `scope`로 `open_cursor`를 호출(404·409). 반환값 = 시작 커서.
- 핸들러: `async for e in stream_events(...): yield e`.
- 헤더: FastAPI가 이미 `Cache-Control: no-cache`, `X-Accel-Buffering: no`를 넣는다. `Connection: keep-alive`는 Response 파라미터로 추가한다(HTTP/1.1 기본값이라도 명시).

## 종료
- 연결 해제·취소: Starlette가 generator를 취소한다 → CancelledError → finally. 세션은 `with`에서 이미 닫혀 있다.
- 서버 종료: `Dockerfile` CMD와 docs 실행 명령에 `--timeout-graceful-shutdown 5`를 추가한다. uvicorn SIGTERM 시나리오에서 5초 안에 종료되는지 검증한다.

## 테스트 (W3)
- `tests/integration/test_sse.py`: 같은 프로세스에서 `uvicorn.Server`를 스레드로 띄우고(빈 포트, dependency override로 테스트 DB), `httpx` 스트림으로 필수 1–6, 8, 9를 검증. Heartbeat 테스트는 짧은 설정값을 쓴다.
- 필수 7(다른 프로세스): 테스트 DB를 가리키는 `subprocess` uvicorn(RUNNER_ENABLED=true)으로 이벤트를 만들고, 다른 subprocess(RUNNER_ENABLED=false)로 구독한다.
- 성능: `tests/perf/test_sse_perf.py`(perf 마커)와 측정 스크립트. x1·x4·x16 지연(이벤트 행의 커밋 시각 기준; `world_events.created_at`이 있으면 사용, 없으면 Tick 응답 시각) 그리고 동시 1·10·50 연결의 `pg_stat_activity`.
