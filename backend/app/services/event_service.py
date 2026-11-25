from uuid import UUID

from app.core.exceptions import ConflictError, NotFoundError
from app.repositories.interfaces import UnitOfWork
from app.schemas.event import WorldEventRead
from app.usecases.events import EventStreamUseCase


class EventStreamService(EventStreamUseCase):
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def open_cursor(self, world_id: UUID, cursor: int) -> int:
        if self._uow.worlds.get(world_id) is None:
            raise NotFoundError("WORLD_NOT_FOUND", "World not found")

        current = self._uow.events.max_sequence(world_id)
        
        if cursor > current:
            raise ConflictError(
                "EVENT_CURSOR_AHEAD", "Cursor is ahead of the latest event", {"current_cursor": current}
            )
        
        return cursor

    def list_after(self, world_id: UUID, after: int, limit: int) -> list[WorldEventRead]:
        return self._uow.events.list_after(world_id, after, limit)
