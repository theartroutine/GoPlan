"""Share only concurrent chat visibility reads, never payloads or decisions."""

import asyncio
from threading import Lock
from uuid import UUID

from channels.db import database_sync_to_async

from chat.models import ChatMessageSenderKind
from chat.services import (
    build_visible_chat_event_for_viewer,
    can_receive_chat_push,
    personalize_chat_event_payload_for_viewer,
    read_chat_viewers,
)
from realtime.services import check_ws_session
from trips.services import TripNotFoundError

_MAX_BATCHES = 64
_MAX_VIEWERS = 128
_pending = {}
_running = set()
_lock = Lock()


class _Batch:
    def __init__(self, key):
        self.key = key
        self.ids = []
        self.task = key[0].create_task(self.read())
        self.task.add_done_callback(self.finished)

    def detach(self):
        if _pending.get(self.key) is self:
            del _pending[self.key]

    @database_sync_to_async
    def read(self):
        # Join only until the database thread starts work. Never attach
        # later pushes to a statement that may already have a snapshot.
        with _lock:
            self.detach()
        _, trip_id, message_id = self.key
        return read_chat_viewers(trip_id, message_id, self.ids)

    def finished(self, task):
        with _lock:
            self.detach()  # Also handle cancellation before read() starts.
            _running.remove(self)
        if not task.cancelled():
            task.exception()  # Observe errors even if every waiter disconnected.


async def _visible(viewer, trip_id, message_id=None):
    key = asyncio.get_running_loop(), trip_id, message_id
    with _lock:
        batch = _pending.get(key)
        if batch is None and len(_running) < _MAX_BATCHES:
            batch = _pending[key] = _Batch(key)
            _running.add(batch)
        if batch is not None:
            batch.ids.append(viewer.pk)
            if len(batch.ids) >= _MAX_VIEWERS:
                batch.detach()

    if batch is None:
        rows = await database_sync_to_async(read_chat_viewers)(trip_id, message_id, [viewer.pk])
    else:
        rows = await asyncio.shield(batch.task)
    return can_receive_chat_push(viewer, rows.get(viewer.pk))


async def visible_chat_event(data, viewer):
    message = data.get("message")
    if (
        data["type"] == "chat.message"
        and isinstance(message, dict)
        and message.get("sender_kind") == ChatMessageSenderKind.USER
        and not message.get("action_drafts")
    ):
        try:
            trip_id = UUID(data["trip_id"])
            message_id = UUID(str(message.get("id")))
        except ValueError:
            pass
        else:
            if await _visible(viewer, trip_id, message_id):
                return personalize_chat_event_payload_for_viewer(data, viewer)
            return None
    return await database_sync_to_async(build_visible_chat_event_for_viewer)(data, viewer)


async def ensure_typing_access(viewer, trip_id):
    try:
        normalized = UUID(trip_id)
    except ValueError as exc:
        await database_sync_to_async(check_ws_session)(viewer)
        raise TripNotFoundError("Trip not found.") from exc
    await _visible(viewer, normalized)
