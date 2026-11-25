import asyncio
import uuid
from contextlib import contextmanager

import pytest

from app.api import sse
from app.api.v1.endpoints.events import get_start_cursor
from app.core.exceptions import ConflictError, DomainValidationError, NotFoundError
from app.schemas.event import WorldEventRead
from app.schemas.world import WorldCreate
from app.services import EventStreamService, WorldService
from tests.services.fakes import FakeEnginePort, FakeUnitOfWork


def ev(seq):
    return WorldEventRead(sequence=seq, tick=1, type="t.x", payload={"a": seq}, schema_version=1)


@pytest.fixture
def uow():
    return FakeUnitOfWork()


@pytest.fixture
def wid(uow):
    return WorldService(uow, FakeEnginePort(), "0").create_world(WorldCreate(name="w")).id


def seed(uow, wid, n):
    uow.events.items = [(wid, ev(i)) for i in range(1, n + 1)]
    uow.events.seq[wid] = n


def test_open_cursor_world_not_found(uow):
    with pytest.raises(NotFoundError) as e:
        EventStreamService(uow).open_cursor(uuid.uuid4(), 0)
    assert e.value.code == "WORLD_NOT_FOUND"


def test_open_cursor_ahead_conflict(uow, wid):
    seed(uow, wid, 3)
    with pytest.raises(ConflictError) as e:
        EventStreamService(uow).open_cursor(wid, 4)
    assert e.value.code == "EVENT_CURSOR_AHEAD"
    assert e.value.details == {"current_cursor": 3}


def test_open_cursor_ok(uow, wid):
    seed(uow, wid, 3)
    svc = EventStreamService(uow)
    assert svc.open_cursor(wid, 3) == 3
    assert svc.open_cursor(wid, 0) == 0


def _scope(uow):
    @contextmanager
    def scope():
        yield EventStreamService(uow)

    return scope


def test_cursor_dependency_priority_and_validation(uow, wid):
    seed(uow, wid, 5)
    scope = _scope(uow)
    assert get_start_cursor(wid, after=1, last_event_id="3", scope=scope) == 3
    assert get_start_cursor(wid, after=2, last_event_id=None, scope=scope) == 2
    for bad in ("abc", "-1", "1.5", ""):
        with pytest.raises(DomainValidationError) as e:
            get_start_cursor(wid, after=None, last_event_id=bad, scope=scope)
        assert e.value.code == "VALIDATION_ERROR"
    with pytest.raises(DomainValidationError):
        get_start_cursor(wid, after=None, last_event_id=None, scope=scope)
    with pytest.raises(ConflictError):
        get_start_cursor(wid, after=None, last_event_id="6", scope=scope)


async def _take(agen, n):
    return [await agen.__anext__() for _ in range(n)]


def _stream(uow, wid, cursor, **kw):
    opts = dict(poll_ms=1000, batch=2, heartbeat_ms=10**9, retry_ms=3000) | kw
    return sse.stream_events(_scope(uow), wid, cursor, **opts)


def test_stream_retry_first_then_batches_without_sleep_and_cursor_advance(uow, wid, monkeypatch):
    seed(uow, wid, 5)
    sleeps = []

    async def fake_sleep(s):
        sleeps.append(s)

    monkeypatch.setattr(sse.asyncio, "sleep", fake_sleep)

    async def run():
        agen = _stream(uow, wid, 1)
        out = await _take(agen, 5)  # retry + seq 2,3,4,5
        assert sleeps == []  # batch(2) full twice -> caught up with no sleep
        uow.events.items.append((wid, ev(6)))
        more = await _take(agen, 1)
        assert sleeps == []  # 6 is found by the immediate re-query that follows a full batch
        assert sse.active_streams() == 1
        await agen.aclose()
        assert sse.active_streams() == 0
        return out + more

    out = asyncio.run(run())
    assert out[0].retry == 3000 and out[0].comment == "connected" and out[0].id is None
    assert [e.id for e in out[1:]] == ["2", "3", "4", "5", "6"]
    assert out[1].event == "t.x"
    assert out[1].raw_data == ev(2).model_dump_json()


def test_stream_heartbeat_has_no_id_and_does_not_move_cursor(uow, wid, monkeypatch):
    seed(uow, wid, 1)

    real = asyncio.sleep
    monkeypatch.setattr(sse.asyncio, "sleep", lambda s: real(0))

    async def run():
        agen = _stream(uow, wid, 1, heartbeat_ms=0)
        out = await _take(agen, 3)  # connected, ping, ping
        uow.events.items.append((wid, ev(2)))
        rest = []
        while not rest or rest[-1].id is None:
            rest.append(await agen.__anext__())
        await agen.aclose()
        return out, rest

    out, rest = asyncio.run(run())
    assert [e.comment for e in out] == ["connected", "ping", "ping"]
    assert all(e.id is None for e in out)
    assert rest[-1].id == "2"  # cursor stayed at 1 through pings


def test_stream_survives_fetch_error(uow, wid, monkeypatch):
    seed(uow, wid, 1)
    calls = {"n": 0}
    orig = uow.events.list_after

    def flaky(w, a, lim):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("db down")
        return orig(w, a, lim)

    uow.events.list_after = flaky
    real = asyncio.sleep
    monkeypatch.setattr(sse.asyncio, "sleep", lambda s: real(0))

    async def run():
        agen = _stream(uow, wid, 0)
        out = await _take(agen, 2)
        await agen.aclose()
        return out

    assert asyncio.run(run())[1].id == "1"
