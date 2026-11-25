from abc import ABC, abstractmethod
from uuid import UUID

from app.schemas.event import WorldEventRead


class EventStreamUseCase(ABC):
    """Read-only event reads for SSE. Each scope call is short-lived; the session is closed by the scope."""

    @abstractmethod
    def open_cursor(self, world_id: UUID, cursor: int) -> int:
        """Raises NotFoundError WORLD_NOT_FOUND; ConflictError EVENT_CURSOR_AHEAD
        (details={"current_cursor": max}) if cursor > max sequence. Returns cursor."""

    @abstractmethod
    def list_after(self, world_id: UUID, after: int, limit: int) -> list[WorldEventRead]:
        """Events with sequence > after, ascending, at most limit."""
