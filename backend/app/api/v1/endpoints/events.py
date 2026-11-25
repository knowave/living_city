import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Response
from fastapi.sse import EventSourceResponse

from app.api.deps import EventScope, get_event_scope
from app.api.sse import stream_events
from app.core.config import settings
from app.core.exceptions import DomainValidationError

router = APIRouter(prefix="/worlds", tags=["events"])


def get_start_cursor(
    world_id: uuid.UUID,
    after: Annotated[int | None, Query(ge=0)] = None,
    last_event_id: Annotated[str | None, Header()] = None,
    scope: EventScope = Depends(get_event_scope),
) -> int:
    """
    Last-Event-ID wins over ?after. 
    Resolved before the stream starts so errors keep their status.
    """

    if last_event_id is not None:
        if not last_event_id.isascii() or not last_event_id.isdigit():
            raise DomainValidationError(
                "VALIDATION_ERROR", "Last-Event-ID must be a non-negative integer"
            )
        cursor = int(last_event_id)
    elif after is not None:
        cursor = after
    else:
        raise DomainValidationError(
            "VALIDATION_ERROR", "Last-Event-ID header or 'after' query is required"
        )
    with scope() as use_case:
        return use_case.open_cursor(world_id, cursor)


@router.get("/{world_id}/events", response_class=EventSourceResponse)
async def stream_world_events(
    world_id: uuid.UUID,
    response: Response,
    cursor: Annotated[int, Depends(get_start_cursor)],
    scope: Annotated[EventScope, Depends(get_event_scope)],
):
    response.headers["Connection"] = "keep-alive"
    async for event in stream_events(
        scope,
        world_id,
        cursor,
        poll_ms=settings.SSE_POLL_INTERVAL_MS,
        batch=settings.SSE_BATCH_SIZE,
        heartbeat_ms=settings.SSE_HEARTBEAT_INTERVAL_MS,
        retry_ms=settings.SSE_RETRY_MS,
    ):
        yield event
