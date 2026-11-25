"""SSE /worlds/{id}/events against a real in-process uvicorn + PostgreSQL (spec AC16-22)."""

import signal
import threading
import time
import uuid
from contextlib import contextmanager
from types import SimpleNamespace

import httpx
import pytest
import uvicorn
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

import app.api.sse as sse_mod
from app.api.deps import get_db, get_event_scope
from app.core.config import settings
from app.main import app
from app.models import WorldEvent
from app.repositories.sqlalchemy import SqlAlchemyUnitOfWork
from app.repositories.sqlalchemy import repositories as repo_mod
from app.services.event_service import EventStreamService
from tests.integration.conftest import http_pause
from tests.integration.live import running_world  # noqa: F401
from tests.integration.sse_support import SseReader, free_port, spawn_uvicorn, stop_proc
from tests.integration.test_runner_integration import new_world

pytestmark = pytest.mark.integration

API = "/api/v1"


@pytest.fixture
def server(pg_engine, monkeypatch):
    monkeypatch.setattr(settings, "SSE_POLL_INTERVAL_MS", 50)
    monkeypatch.setattr(settings, "SSE_HEARTBEAT_INTERVAL_MS", 400)
    maker = sessionmaker(bind=pg_engine, autoflush=False, expire_on_commit=False)

    def _db():
        s = maker()
        try:
            yield s
        finally:
            s.rollback()
            s.close()

    @contextmanager
    def scope():
        with maker() as db:
            yield EventStreamService(SqlAlchemyUnitOfWork(db))

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_event_scope] = lambda: scope
    port = free_port()
    srv = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off", timeout_graceful_shutdown=2)
    )
    th = threading.Thread(target=srv.run, daemon=True)
    th.start()
    end = time.monotonic() + 10
    while not srv.started and time.monotonic() < end:
        time.sleep(0.02)
    assert srv.started
    base = f"http://127.0.0.1:{port}"
    http = httpx.Client(base_url=base, timeout=30)
    readers = []

    def open_sse(wid, *, after=None, last_event_id=None):
        r = SseReader(
            f"{base}{API}/worlds/{wid}/events",
            headers={"Last-Event-ID": last_event_id} if last_event_id is not None else None,
            params={"after": after} if after is not None else None,
        )
        readers.append(r)
        return r

    yield SimpleNamespace(base=base, http=http, open=open_sse, maker=maker, engine=pg_engine)
    for r in readers:
        r.close()
    http.close()
    srv.should_exit = True
    th.join(10)
    app.dependency_overrides.clear()


# ---------- helpers ----------
def make_world(http):
    r = http.post(f"{API}/worlds", json={"name": "sse", "seed": 3})
    assert r.status_code == 201, r.text
    wid = r.json()["id"]
    http_pause(http, wid)
    return wid


def advance(http, wid, n=1):
    view = http.get(f"{API}/worlds/{wid}/view").json()
    r = http.post(f"{API}/worlds/{wid}/ticks", json={"count": n, "expected_tick": view["as_of_tick"]})
    assert r.status_code == 200, r.text
    return r.json()


def cursor_of(http, wid):
    return http.get(f"{API}/worlds/{wid}/view").json()["event_cursor"]


def db_events(engine, wid, after=0):
    with Session(engine) as s:
        rows = s.scalars(
            select(WorldEvent).where(WorldEvent.world_id == uuid.UUID(str(wid)), WorldEvent.sequence > after)
            .order_by(WorldEvent.sequence)
        ).all()
        return [
            {"sequence": r.sequence, "tick": r.tick, "type": r.type, "payload": r.payload, "schema_version": r.schema_version}
            for r in rows
        ]


def frame_event(f):
    import json

    return json.loads(f["data"])


# ---------- required 1-3 ----------
def test_stream_delivers_all_events_after_view_cursor_exactly_as_stored(server):
    wid = make_world(server.http)
    advance(server.http, wid, 2)
    cur = cursor_of(server.http, wid)
    r = server.open(wid, after=cur)
    advance(server.http, wid, 3)
    expected = db_events(server.engine, wid, cur)
    assert expected
    assert r.wait(lambda r: len(r.events) >= len(expected))
    assert [frame_event(f) for f in r.events] == expected
    assert [f["event"] for f in r.events] == [e["type"] for e in expected]
    assert r.seqs == sorted(r.seqs) and r.seqs[0] == cur + 1


def test_events_committed_before_connect_arrive_first_then_live_ones_follow(server):
    wid = make_world(server.http)
    cur = cursor_of(server.http, wid)
    advance(server.http, wid, 2)  # committed between /view and connect
    mid = cursor_of(server.http, wid)
    r = server.open(wid, after=cur)
    assert r.wait(lambda r: r.seqs and r.seqs[-1] >= mid)
    assert r.seqs[0] == cur + 1
    advance(server.http, wid, 1)
    end = cursor_of(server.http, wid)
    assert r.wait(lambda r: r.seqs[-1] >= end)
    assert r.seqs == list(range(cur + 1, end + 1))


def test_reconnect_with_last_event_id_resumes_without_duplicates(server):
    wid = make_world(server.http)
    advance(server.http, wid, 3)
    total = cursor_of(server.http, wid)
    mid = total // 2
    r = server.open(wid, last_event_id=str(mid))
    assert r.wait(lambda r: r.seqs and r.seqs[-1] >= total)
    assert r.seqs == list(range(mid + 1, total + 1))


def test_last_event_id_header_wins_over_after_query(server):
    wid = make_world(server.http)
    advance(server.http, wid, 3)
    total = cursor_of(server.http, wid)
    mid = total // 2
    r = server.open(wid, after=0, last_event_id=str(mid))
    assert r.wait(lambda r: r.seqs and r.seqs[-1] >= total)
    assert r.seqs[0] == mid + 1


# ---------- required 4 ----------
def test_rolled_back_tick_emits_no_events_and_stream_continues(server):
    wid = make_world(server.http)
    advance(server.http, wid, 24)
    cur = cursor_of(server.http, wid)
    r = server.open(wid, after=cur)
    orig = repo_mod.SqlSimulationPersistence._insert

    def boom(self, model, rows):
        if model.__name__ == "WorldSnapshot":  # events are flushed in the same tx before this
            raise RuntimeError("injected")
        return orig(self, model, rows)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(repo_mod.SqlSimulationPersistence, "_insert", boom)
        view = server.http.get(f"{API}/worlds/{wid}/view").json()
        resp = server.http.post(f"{API}/worlds/{wid}/ticks", json={"count": 24, "expected_tick": view["as_of_tick"]})
        assert resp.status_code >= 400
        time.sleep(0.5)  # several polls
        assert r.events == []
        assert cursor_of(server.http, wid) == cur
    advance(server.http, wid, 1)
    end = cursor_of(server.http, wid)
    assert end > cur
    assert r.wait(lambda r: r.seqs and r.seqs[-1] >= end)
    assert r.seqs == list(range(cur + 1, end + 1))


# ---------- required 5 ----------
def test_x16_runner_stream_is_contiguous_and_equals_db(server, running_world):
    r = server.open(running_world, after=0)
    time.sleep(3)
    got = list(r.seqs)
    assert len(got) > 50
    assert got == list(range(1, len(got) + 1))
    rows = db_events(server.engine, running_world)[: len(got)]
    assert [frame_event(f) for f in r.events[: len(rows)]] == rows


# ---------- required 6 ----------
def test_concurrent_clients_receive_identical_sequences(server):
    wid = make_world(server.http)
    rs = [server.open(wid, after=0) for _ in range(4)]
    advance(server.http, wid, 4)
    total = cursor_of(server.http, wid)
    for r in rs:
        assert r.wait(lambda r: r.seqs and r.seqs[-1] >= total)
    assert all(r.seqs == list(range(1, total + 1)) for r in rs)
    assert all([f["data"] for f in r.events] == [f["data"] for f in rs[0].events] for r in rs)


# ---------- required 8 ----------
def test_disconnect_releases_stream_and_db_connections(server):
    wid = make_world(server.http)
    advance(server.http, wid, 1)
    mon = create_engine(server.engine.url, poolclass=NullPool)
    # 'idle in transaction' = leaked SSE session; plain 'active' may be an unrelated runner from earlier tests in the shared DB
    q = text("SELECT count(*) FILTER (WHERE state LIKE 'idle in transaction%') FROM pg_stat_activity "
             "WHERE datname = current_database() AND pid <> pg_backend_pid()")
    rs = [server.open(wid, after=0) for _ in range(5)]
    assert rs[0].wait(lambda r: r.events)
    assert sse_mod.active_streams() == 5
    for r in rs:
        r.close()
    end = time.monotonic() + 5
    while time.monotonic() < end and (sse_mod.active_streams() or server.engine.pool.checkedout()):
        time.sleep(0.05)
    assert sse_mod.active_streams() == 0
    assert server.engine.pool.checkedout() == 0
    with mon.connect() as c:
        assert c.scalar(q) == 0
    mon.dispose()


# ---------- required 9 ----------
def test_heartbeat_is_comment_without_id_and_does_not_move_cursor(server):
    wid = make_world(server.http)
    advance(server.http, wid, 1)
    cur = cursor_of(server.http, wid)
    r = server.open(wid, after=cur)
    assert r.wait(lambda r: any("ping" in f["comments"] for f in r.frames), timeout=5)
    ping = next(f for f in r.frames if "ping" in f["comments"])
    assert ping["id"] is None and ping["data"] is None
    advance(server.http, wid, 1)
    assert r.wait(lambda r: r.events)
    assert r.seqs[0] == cur + 1


# ---------- errors / headers ----------
def test_unknown_world_returns_404(server):
    r = server.open(uuid.uuid4(), after=0)
    assert r.status == 404 and r.body["error"]["code"] == "WORLD_NOT_FOUND"


def test_cursor_ahead_returns_409_with_current_cursor(server):
    wid = make_world(server.http)
    advance(server.http, wid, 1)
    cur = cursor_of(server.http, wid)
    r = server.open(wid, after=cur + 5)
    assert r.status == 409
    assert r.body["error"]["code"] == "EVENT_CURSOR_AHEAD"
    assert r.body["error"]["details"]["current_cursor"] == cur


@pytest.mark.parametrize("kw", [{}, {"last_event_id": "abc"}, {"last_event_id": "-1"}, {"after": -1}])
def test_missing_or_malformed_cursor_returns_422(server, kw):
    wid = make_world(server.http)
    r = server.open(wid, **kw)
    assert r.status == 422 and r.body["error"]["code"] == "VALIDATION_ERROR"


def test_response_headers_and_first_frame_retry(server):
    wid = make_world(server.http)
    r = server.open(wid, after=0)
    assert r.wait(lambda r: r.frames)
    h = r.headers
    assert h["content-type"].startswith("text/event-stream")
    assert h["cache-control"] == "no-cache"
    assert h["x-accel-buffering"] == "no"
    print("Connection header:", h.get("connection"))
    assert r.frames[0]["retry"] == "3000"
    assert r.frames[0]["id"] is None


# ---------- required 7: other process ----------
def test_events_from_another_process_runner_reach_subscriber_on_second_process(pg_engine):
    wid = new_world(pg_engine, running=True, speed=16, seed=9)
    url = pg_engine.url.render_as_string(hide_password=False)
    p1 = p2 = None
    r = None
    try:
        p1 = spawn_uvicorn(url, free_port(), runner=True, extra_env={"RUNNER_TICK_INTERVAL_MS": "100"})
        port2 = free_port()
        p2 = spawn_uvicorn(url, port2, runner=False, extra_env={"SSE_POLL_INTERVAL_MS": "100"})
        r = SseReader(f"http://127.0.0.1:{port2}{API}/worlds/{wid}/events", params={"after": 0})
        assert r.status == 200
        assert r.wait(lambda r: len(r.seqs) >= 100, timeout=30)
        assert r.seqs == list(range(1, len(r.seqs) + 1))
    finally:
        if r:
            r.close()
        codes = [stop_proc(p) for p in (p1, p2) if p]
    assert len(codes) == 2  # both exited


# ---------- graceful shutdown ----------
def test_sigterm_with_open_stream_exits_within_8s(pg_engine):
    wid = new_world(pg_engine, running=False)
    url = pg_engine.url.render_as_string(hide_password=False)
    port = free_port()
    p = spawn_uvicorn(url, port, runner=False, args=("--timeout-graceful-shutdown", "5"))
    r = None
    try:
        r = SseReader(f"http://127.0.0.1:{port}{API}/worlds/{wid}/events", params={"after": 0})
        assert r.status == 200
        assert r.wait(lambda r: r.frames)
        t0 = time.monotonic()
        p.send_signal(signal.SIGTERM)
        p.wait(8)
        print(f"shutdown with open SSE stream took {time.monotonic() - t0:.2f}s")
    finally:
        if r:
            r.close()
        if p.poll() is None:
            p.kill()
    assert p.returncode is not None
