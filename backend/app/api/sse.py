import asyncio
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractContextManager
from uuid import UUID

from fastapi.sse import ServerSentEvent

from app.usecases.events import EventStreamUseCase

logger = logging.getLogger(__name__)

EventScope = Callable[[], AbstractContextManager[EventStreamUseCase]]

_active = 0


def active_streams() -> int:
    return _active


async def stream_events(
    scope: EventScope,
    world_id: UUID,
    cursor: int,
    *,
    poll_ms: int,
    batch: int,
    heartbeat_ms: int,
    retry_ms: int,
) -> AsyncIterator[ServerSentEvent]:
    global _active
    _active += 1
    try:
        yield ServerSentEvent(retry=retry_ms, comment="connected")
        last_sent = time.monotonic()

        def _fetch():
            with scope() as uc:  # new session per poll; closed before we sleep
                return uc.list_after(world_id, cursor, batch)

        while True:
            try:
                rows = await asyncio.to_thread(_fetch)
            except Exception:
                logger.exception("SSE poll failed for world %s; retrying", world_id)
                rows = []
            for row in rows:
                yield ServerSentEvent(id=str(row.sequence), event=row.type, raw_data=row.model_dump_json())
                cursor = row.sequence
                last_sent = time.monotonic()
            if len(rows) == batch:
                continue
            if (time.monotonic() - last_sent) * 1000 >= heartbeat_ms:
                yield ServerSentEvent(comment="ping")
                last_sent = time.monotonic()
            await asyncio.sleep(poll_ms / 1000)
    finally:
        _active -= 1
