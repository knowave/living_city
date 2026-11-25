"""SSE test helpers: async-httpx reader in its own thread + uvicorn subprocess launcher."""

import asyncio
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx

BACKEND = Path(__file__).resolve().parents[2]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class SseReader:
    """Streams GET url in a background thread; `frames` holds parsed SSE frames (id/event/data/comments/retry/t)."""

    def __init__(self, url, headers=None, params=None):
        self.url, self.headers_in, self.params = url, headers, params
        self.frames: list[dict] = []
        self.status = self.headers = self.body = self.error = None
        self.ready, self.done = threading.Event(), threading.Event()
        self._loop = self._task = None
        self._thread = threading.Thread(target=lambda: asyncio.run(self._run()), daemon=True)
        self._thread.start()
        assert self.ready.wait(10), "no response headers"

    @property
    def events(self):
        return [f for f in self.frames if f["id"] is not None]

    @property
    def seqs(self):
        return [int(f["id"]) for f in self.events]

    async def _run(self):
        self._loop, self._task = asyncio.get_running_loop(), asyncio.current_task()
        try:
            async with httpx.AsyncClient(timeout=None) as c:
                async with c.stream("GET", self.url, headers=self.headers_in, params=self.params) as r:
                    self.status, self.headers = r.status_code, r.headers
                    if r.status_code != 200:
                        self.body = json.loads(await r.aread())
                        return
                    self.ready.set()
                    cur = {"id": None, "event": None, "data": None, "comments": [], "retry": None}
                    async for line in r.aiter_lines():
                        if line == "":
                            if cur["id"] or cur["data"] or cur["comments"] or cur["retry"]:
                                cur["t"] = time.time()
                                self.frames.append(cur)
                            cur = {"id": None, "event": None, "data": None, "comments": [], "retry": None}
                        elif line.startswith(":"):
                            cur["comments"].append(line[1:].strip())
                        else:
                            k, _, v = line.partition(":")
                            cur[k] = v[1:] if v.startswith(" ") else v
        except asyncio.CancelledError:
            pass
        except Exception as e:  # noqa: BLE001
            self.error = e
        finally:
            self.ready.set()
            self.done.set()

    def wait(self, pred, timeout=10.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if pred(self):
                return True
            time.sleep(0.02)
        return False

    def close(self):
        if self._loop and not self.done.is_set():
            self._loop.call_soon_threadsafe(self._task.cancel)
        self.done.wait(5)


def spawn_uvicorn(db_url, port, *, runner, extra_env=None, args=()):
    env = {**os.environ, "DATABASE_URL": db_url, "RUNNER_ENABLED": str(runner).lower(), "DB_AUTO_SYNC": "false",
           **(extra_env or {})}
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(port), "--log-level", "warning", *args],
        cwd=BACKEND, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    end = time.monotonic() + 30
    while time.monotonic() < end:
        assert proc.poll() is None, "uvicorn exited early"
        try:
            if httpx.get(f"http://127.0.0.1:{port}/api/v1/health", timeout=1).status_code == 200:
                return proc
        except httpx.HTTPError:
            time.sleep(0.1)
    proc.kill()
    raise AssertionError("uvicorn did not start")


def stop_proc(proc, timeout=15):
    """SIGTERM and wait; returns exit code (kills + raises if it hangs)."""
    if proc.poll() is None:
        proc.terminate()
    try:
        return proc.wait(timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        raise AssertionError("process did not exit after SIGTERM")
