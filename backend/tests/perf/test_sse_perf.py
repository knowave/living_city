"""SSE measurement (report-only). Run: `uv run pytest -q -m perf tests/perf/test_sse_perf.py -s`.

Real uvicorn subprocesses on a temp DB: a Runner process (RUNNER_TICK_INTERVAL_MS default 1000) and an SSE process
(default SSE settings, poll 500ms). Processes are tagged with PGAPPNAME so pg_stat_activity can split them.
Latency = client receive wall-clock - world_events.created_at (server_default now() = transaction START time, so the
number is conservative: it includes the tick compute time inside the transaction).
"""

import random
import statistics
import threading
import time
import uuid

import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from app.models import WorldEvent
from tests.integration.conftest import pg_engine  # noqa: F401
from tests.integration.sse_support import SseReader, free_port, spawn_uvicorn, stop_proc
from tests.integration.test_runner_integration import new_world, set_status

pytestmark = [pytest.mark.perf, pytest.mark.integration]

API = "/api/v1"
POOL_MAX = 15  # create_engine default: pool_size 5 + max_overflow 10


@pytest.fixture(scope="module")
def procs(pg_engine):  # noqa: F811
    url = pg_engine.url.render_as_string(hide_password=False)
    port = free_port()
    runner = spawn_uvicorn(url, port + 0, runner=True, extra_env={"PGAPPNAME": "runner"})
    sse_port = free_port()
    sse = spawn_uvicorn(url, sse_port, runner=False, extra_env={"PGAPPNAME": "sse"})
    yield f"http://127.0.0.1:{sse_port}{API}"
    for p in (sse, runner):
        stop_proc(p)


def cursor(pg_engine, wid):
    with Session(pg_engine) as s:
        return s.scalar(text("SELECT coalesce(max(sequence),0) FROM world_events WHERE world_id=:w"), {"w": wid})


def created_at(pg_engine, wid):
    with Session(pg_engine) as s:
        rows = s.execute(select(WorldEvent.sequence, WorldEvent.created_at).where(WorldEvent.world_id == wid))
        return {seq: ts.timestamp() for seq, ts in rows}


@pytest.mark.parametrize("speed", [1, 4, 16])
def test_report_delivery_latency(pg_engine, procs, speed):  # noqa: F811
    wid = new_world(pg_engine, running=True, speed=speed, seed=11)
    time.sleep(3)  # let the runner pick it up
    start = cursor(pg_engine, wid)
    r = SseReader(f"{procs}/worlds/{wid}/events", params={"after": start})
    try:
        time.sleep(25)
    finally:
        r.close()
        set_status(pg_engine, wid, "PAUSED")
    ts = created_at(pg_engine, wid)
    lat = sorted((f["t"] - ts[int(f["id"])]) * 1000 for f in r.events)
    assert r.seqs == list(range(start + 1, start + 1 + len(r.seqs)))
    assert lat
    p = lambda q: lat[min(len(lat) - 1, int(q * len(lat)))]  # noqa: E731
    print(f"\nLATENCY x{speed}: events={len(lat)} mean={statistics.mean(lat):.0f} p50={p(.5):.0f} "
          f"p95={p(.95):.0f} max={lat[-1]:.0f} ms  (criterion p95<=1000: {'OK' if p(.95) <= 1000 else 'OVER'})")


def _sample(url, stop, out):
    eng = create_engine(url, poolclass=NullPool)
    q = text("SELECT application_name, state FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()")
    with eng.connect() as c:
        while not stop.is_set():
            rows = c.execute(q).all()
            sse = [s for a, s in rows if a == "sse"]
            out.append((len(sse), sum(1 for s in sse if s != "idle")))
            time.sleep(0.1)
    eng.dispose()


def _xacts(c):
    c.commit()  # pg_stat_* is snapshotted per transaction; end it so the next read is fresh
    return c.scalar(text("SELECT xact_commit + xact_rollback FROM pg_stat_database WHERE datname=current_database()"))


@pytest.mark.parametrize("n", [0, 1, 10, 50])
def test_report_connection_load(pg_engine, procs, n):  # noqa: F811
    wid = new_world(pg_engine, running=True, speed=4, seed=12)
    time.sleep(2)
    url = pg_engine.url.render_as_string(hide_password=False)
    readers = [SseReader(f"{procs}/worlds/{wid}/events", params={"after": cursor(pg_engine, wid)}) for _ in range(n)]
    time.sleep(1)
    stop, samples = threading.Event(), []
    th = threading.Thread(target=_sample, args=(url, stop, samples))
    th.start()
    mon = create_engine(url, poolclass=NullPool)
    with mon.connect() as c:
        x0, t0 = _xacts(c), time.monotonic()
        time.sleep(12)
        qps = (_xacts(c) - x0) / (time.monotonic() - t0)
        # avg time of the poll query itself (psql-side, same SQL shape), pg_stat_statements is not preloaded
        t = time.perf_counter()
        for _ in range(100):
            c.execute(text("SELECT * FROM world_events WHERE world_id=:w AND sequence>:a ORDER BY sequence LIMIT 500"),
                      {"w": wid, "a": 10**9})
        q_ms = (time.perf_counter() - t) * 10
    mon.dispose()
    stop.set()
    th.join()
    ok = all(rd.error is None and rd.status == 200 for rd in readers)
    for rd in readers:
        rd.close()
    set_status(pg_engine, wid, "PAUSED")
    mx_total = max(s[0] for s in samples)
    mx_active = max(s[1] for s in samples)
    print(f"\nLOAD n={n}: sse_pg_conns_max={mx_total} (pool max {POOL_MAX}) active_max={mx_active} "
          f"db_xacts/s(all procs incl. runner)={qps:.1f} empty-poll query avg={q_ms:.2f}ms samples={len(samples)} readers_ok={ok}")
    assert ok and mx_total <= POOL_MAX


def test_report_reconnect_during_x16(pg_engine, procs):  # noqa: F811
    wid = new_world(pg_engine, running=True, speed=16, seed=13)
    time.sleep(2)
    start = last = cursor(pg_engine, wid)
    got, conns = [], 0
    end = time.monotonic() + 15
    while time.monotonic() < end:
        r = SseReader(f"{procs}/worlds/{wid}/events", headers={"Last-Event-ID": str(last)})
        conns += 1
        time.sleep(random.uniform(0.4, 1.5))
        r.close()
        got += r.seqs
        if r.seqs:
            last = r.seqs[-1]
    set_status(pg_engine, wid, "PAUSED")
    with Session(pg_engine) as s:
        db = list(s.scalars(select(WorldEvent.sequence).where(WorldEvent.world_id == wid, WorldEvent.sequence > start,
                                                               WorldEvent.sequence <= last).order_by(WorldEvent.sequence)))
    print(f"\nRECONNECT x16: connections={conns} received={len(got)} db_rows_in_range={len(db)} "
          f"dups={len(got) - len(set(got))} equal_to_db={got == db}")
    assert got == db and len(got) > 0
