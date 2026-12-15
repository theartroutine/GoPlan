from __future__ import annotations

import logging
from uuid import UUID

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.conf import settings

from chat.services import (
    build_visible_chat_event_for_viewer,
    ensure_user_can_access_trip_chat,
    ensure_ws_viewer_can_access_trip_chat,
)
from realtime.services import (
    WebSocketSessionExpiredError,
    can_ws_user_read_trip,
    is_ws_user_session_valid,
)
from realtime.trip_tabs import TRIP_DOMAINS, trip_group
from trips.services import TripNotFoundError, get_trip_detail

logger = logging.getLogger(__name__)


class BaseConsumer(AsyncJsonWebsocketConsumer):
    """Abstract base consumer — auth check, heartbeat pong.

    Subclasses (RealtimeConsumer, etc.) inherit auth enforcement and
    ping/pong handling.

    Auth rejection flow (accept-then-close trade-off):
        If the user is anonymous, we accept() first then send an auth_error
        message and close with the appropriate code. This ensures the browser
        reliably receives the close code (closing before accept yields generic
        1006 in most browsers). The connection lives for only a few milliseconds,
        does not join any group, and does not exchange any data.
    """

    async def connect(self):
        selected_subprotocol = self.scope.get("ws_subprotocol")

        if self.scope["user"].is_anonymous:
            await self.accept(subprotocol=selected_subprotocol)
            auth_error = self.scope.get("auth_error", "auth_failed")
            close_code = settings.WS_CLOSE_CODES.get(
                'TOKEN_EXPIRED' if auth_error == 'token_expired' else 'AUTH_FAILED'
            )
            await self.send_json({"type": "auth_error", "code": auth_error})
            await self.close(code=close_code)
            return

        self.user = self.scope["user"]
        await self.accept(subprotocol=selected_subprotocol)

    async def receive_json(self, content, **kwargs):
        if self.scope["user"].is_anonymous:
            return
        # Heartbeat fast path: answer ping without the session DB check so a
        # busy backend never stalls pong past the client timeout. Session
        # validity is still enforced on business messages and push handlers.
        if content.get("type") == "ping":
            await self.send_json({"type": "pong"})
            return
        if not await self._ensure_current_session():
            return
        await self.handle_message(content)

    async def handle_message(self, content):
        """Override in subclasses for domain-specific messages."""
        pass

    async def _ensure_current_session(self):
        is_valid = await database_sync_to_async(is_ws_user_session_valid)(
            self.scope["user"]
        )
        if is_valid:
            return True

        await self._close_expired_session()
        return False

    async def _close_expired_session(self):
        await self.send_json({"type": "auth_error", "code": "auth_failed"})
        await self.close(code=settings.WS_CLOSE_CODES["AUTH_FAILED"])


class RealtimeConsumer(BaseConsumer):
    """Multiplexed consumer at /ws/realtime — notifications + future features.

    Joins user-specific notification group on connect so the service layer
    can push notifications via channel_layer.group_send().
    """

    async def connect(self):
        self._chat_groups = set()
        self._trip_id = None
        user = self.scope["user"]
        if user.is_anonymous:
            await super().connect()
            return

        # A trip read started on socket open must not miss a concurrent handoff.
        self.notification_group = f"notifications_{user.id}"
        try:
            await self.channel_layer.group_add(
                self.notification_group, self.channel_name
            )
        except Exception:
            logger.exception(
                "Failed to join notification group for user %s", user.id
            )
            self.notification_group = None
        await super().connect()

    async def disconnect(self, close_code):
        await self._leave_trip()
        for group_name in getattr(self, "_chat_groups", set()).copy():
            try:
                await self.channel_layer.group_discard(group_name, self.channel_name)
            except Exception:
                logger.exception("Failed to leave chat group %s", group_name)
        self._chat_groups = set()

        if getattr(self, "notification_group", None):
            try:
                await self.channel_layer.group_discard(
                    self.notification_group, self.channel_name
                )
            except Exception:
                logger.exception("Failed to leave notification group")
        await super().disconnect(close_code)

    async def notification_push(self, event):
        """Channel layer handler — forward notification to WebSocket client."""
        if not await self._ensure_current_session():
            return

        data = event.get("data")
        if data is None:
            logger.warning("notification_push received event without 'data' key")
            return
        await self.send_json(data)

    async def handle_message(self, content):
        message_type = content.get("type")
        if message_type in ("trip.subscribe", "trip.unsubscribe"):
            await self._handle_trip_subscription(content)
            return
        if message_type == "chat.subscribe":
            await self._handle_chat_subscribe(content)
            return
        if message_type == "chat.unsubscribe":
            await self._handle_chat_unsubscribe(content)
            return

    async def _leave_trip(self):
        trip_id, self._trip_id = self._trip_id, None
        if trip_id:
            try:
                await self.channel_layer.group_discard(trip_group(trip_id), self.channel_name)
            except Exception:
                logger.exception("Failed to discard trip subscription")

    async def _can_read_trip(self, trip_id):
        try:
            await database_sync_to_async(get_trip_detail)(trip_id, self.user)
            return True
        except TripNotFoundError:
            await self._leave_trip()
            await self.send_json({"type": "trip.denied", "trip_id": trip_id})
        except Exception:
            logger.exception("Could not verify trip subscription")
            await self.close(code=settings.WS_CLOSE_CODES["SERVER_ERROR"])
        return False

    async def _handle_trip_subscription(self, content):
        raw = content.get("trip_id")
        if not isinstance(raw, str):
            return
        try:
            trip_id = str(UUID(raw))
        except ValueError:
            return
        if content["type"] == "trip.unsubscribe":
            if trip_id == self._trip_id:
                await self._leave_trip()
            return

        # Only the current trip layout subscribes, independently of Chat.
        if self._trip_id != trip_id:
            await self._leave_trip()
        if not await self._can_read_trip(trip_id):
            return
        try:
            await self.channel_layer.group_add(trip_group(trip_id), self.channel_name)
        except Exception:
            logger.exception("Could not join trip subscription")
            await self.close(code=settings.WS_CLOSE_CODES["SERVER_ERROR"])
            return
        self._trip_id = trip_id
        await self.send_json({"type": "trip.subscribed", "trip_id": trip_id})

    async def trip_tab_push(self, event):
        trip_id, domain = event.get("trip_id"), event.get("domain")
        if not trip_id or trip_id != self._trip_id or domain not in TRIP_DOMAINS:
            return
        # One query per socket: every subscriber shares the database thread.
        try:
            can_read = await database_sync_to_async(can_ws_user_read_trip)(self.user, trip_id)
        except WebSocketSessionExpiredError:
            await self._close_expired_session()
            return
        except Exception:
            logger.exception("Could not verify trip subscription")
            await self.close(code=settings.WS_CLOSE_CODES["SERVER_ERROR"])
            return
        if not can_read:
            await self._leave_trip()
            await self.send_json({"type": "trip.denied", "trip_id": trip_id})
            return
        await self.send_json({"type": "trip.invalidated", "trip_id": trip_id, "domain": domain})

    async def _handle_chat_subscribe(self, content):
        trip_id = content.get("trip_id")
        if not isinstance(trip_id, str) or not trip_id:
            await self._send_chat_error(
                trip_id or "",
                "TRIP_NOT_FOUND",
                "Trip not found.",
            )
            return

        try:
            canonical_trip_id = str(UUID(trip_id))
        except (TypeError, ValueError):
            await self._send_chat_error(trip_id, "TRIP_NOT_FOUND", "Trip not found.")
            return

        group_name = self._chat_group_name(canonical_trip_id)
        if group_name in self._chat_groups:
            await self.send_json({"type": "chat.subscribed", "trip_id": canonical_trip_id})
            return

        max_chat_subscriptions = settings.WS_MAX_CHAT_SUBSCRIPTIONS_PER_CONNECTION
        if len(self._chat_groups) >= max_chat_subscriptions:
            await self._send_chat_error(
                canonical_trip_id,
                "SUBSCRIPTION_LIMIT_REACHED",
                "Too many chat subscriptions.",
            )
            return

        try:
            await database_sync_to_async(ensure_user_can_access_trip_chat)(
                self.user,
                canonical_trip_id,
            )
        except TripNotFoundError:
            await self._send_chat_error(
                canonical_trip_id,
                "TRIP_NOT_FOUND",
                "Trip not found.",
            )
            return
        except Exception:
            logger.exception("Failed to verify chat access for trip %s", canonical_trip_id)
            await self._send_chat_error(
                canonical_trip_id,
                "SERVER_ERROR",
                "Could not join chat.",
            )
            return

        try:
            await self.channel_layer.group_add(group_name, self.channel_name)
        except Exception:
            logger.exception("Failed to join chat group %s", group_name)
            await self._send_chat_error(
                canonical_trip_id,
                "SERVER_ERROR",
                "Could not join chat.",
            )
            return

        self._chat_groups.add(group_name)
        await self.send_json({"type": "chat.subscribed", "trip_id": canonical_trip_id})

    async def _handle_chat_unsubscribe(self, content):
        trip_id = content.get("trip_id")
        if not isinstance(trip_id, str) or not trip_id:
            return

        try:
            canonical_trip_id = str(UUID(trip_id))
        except (TypeError, ValueError):
            return

        group_name = self._chat_group_name(canonical_trip_id)
        if group_name in self._chat_groups:
            try:
                await self.channel_layer.group_discard(group_name, self.channel_name)
            except Exception:
                logger.exception("Failed to leave chat group %s", group_name)
            self._chat_groups.discard(group_name)

        await self.send_json(
            {"type": "chat.unsubscribed", "trip_id": canonical_trip_id}
        )

    async def chat_message_push(self, event):
        await self._forward_message_event(event, "chat.message")

    async def chat_message_deleted_push(self, event):
        await self._forward_message_event(event, "chat.message_deleted")

    async def chat_reaction_update_push(self, event):
        await self._forward_message_event(event, "chat.reaction_update")

    async def _forward_message_event(self, event, expected_type):
        data = event.get("data")
        if not isinstance(data, dict) or data.get("type") != expected_type:
            logger.warning("Invalid %s event data", expected_type)
            return
        trip_id = data.get("trip_id")
        if not isinstance(trip_id, str) or not trip_id:
            logger.warning("%s event without trip_id", expected_type)
            return

        try:
            # Rechecks the session, membership and hiding in one query.
            payload = await database_sync_to_async(build_visible_chat_event_for_viewer)(
                data, self.user,
            )
        except WebSocketSessionExpiredError:
            await self._close_expired_session()
            return
        except TripNotFoundError:
            await self._discard_chat_group(trip_id)
            await self.send_json({"type": "chat.kicked", "trip_id": trip_id})
            return
        except Exception:
            logger.exception("Failed to prepare %s push", expected_type)
            # Reconnect so the client can reconcile the missed change.
            await self.close(code=settings.WS_CLOSE_CODES["SERVER_ERROR"])
            return

        if payload is not None:
            await self.send_json(payload)

    async def chat_ai_typing_started_push(self, event):
        await self._forward_chat_event_if_authorized(event, "AI typing started")

    async def chat_ai_typing_stopped_push(self, event):
        await self._forward_chat_event_if_authorized(event, "AI typing stopped")

    async def _forward_chat_event_if_authorized(self, event, label: str):
        data = event.get("data")
        if not isinstance(data, dict):
            logger.warning("%s event received without dict data", label)
            return
        trip_id = data.get("trip_id")
        if not isinstance(trip_id, str) or not trip_id:
            logger.warning("%s event received without trip_id", label)
            return
        try:
            await database_sync_to_async(ensure_ws_viewer_can_access_trip_chat)(
                self.user,
                trip_id,
            )
        except WebSocketSessionExpiredError:
            await self._close_expired_session()
            return
        except TripNotFoundError:
            await self._discard_chat_group(trip_id)
            await self.send_json({"type": "chat.kicked", "trip_id": trip_id})
            return
        except Exception:
            logger.exception("Failed to verify chat access before %s push", label)
            return
        await self.send_json(data)

    async def chat_kicked_push(self, event):
        data = event.get("data")
        if not isinstance(data, dict):
            logger.warning("chat_kicked_push received event without dict data")
            return

        user_id = data.get("user_id")
        trip_id = data.get("trip_id")
        # The kick reaches every socket in the chat. Only the target's touches the database.
        if str(user_id) != str(self.user.id) or not isinstance(trip_id, str):
            return
        if not await self._ensure_current_session():
            return

        await self._discard_chat_group(trip_id)
        await self.send_json({"type": "chat.kicked", "trip_id": trip_id})

    async def _discard_chat_group(self, trip_id):
        group_name = self._chat_group_name(trip_id)
        if group_name not in self._chat_groups:
            return
        try:
            await self.channel_layer.group_discard(group_name, self.channel_name)
        except Exception:
            logger.exception("Failed to discard chat group %s", group_name)
        self._chat_groups.discard(group_name)

    async def _send_chat_error(self, trip_id, error_code, detail):
        await self.send_json(
            {
                "type": "chat.error",
                "trip_id": trip_id,
                "error_code": error_code,
                "detail": detail,
            }
        )

    @staticmethod
    def _chat_group_name(trip_id):
        return f"trip_chat_{trip_id}"
