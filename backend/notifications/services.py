import logging
import uuid
from collections.abc import Iterable
from itertools import batched

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction
from django.db.models import Exists, OuterRef
from django.utils import timezone

from notifications.models import Notification, NotificationType, PushDevice
from notifications.push import stage_push, stage_reminder_pushes

logger = logging.getLogger(__name__)


# -------- Exceptions --------


class NotificationNotFoundError(Exception):
    pass


class NotificationPayloadValidationError(ValueError):
    pass


# -------- Payload Schemas --------


NOTIFICATION_PAYLOAD_SCHEMAS = {
    NotificationType.FRIEND_REQUEST: frozenset(),
    NotificationType.FRIEND_ACCEPTED: frozenset(),
    NotificationType.TRIP_INVITATION: frozenset(
        {
            "trip_id",
            "trip_name",
            "destination",
            "start_date",
            "end_date",
            "invitation_id",
        }
    ),
    NotificationType.TRIP_INVITATION_ACCEPTED: frozenset(
        {"trip_id", "trip_name", "accepted_by_name"}
    ),
    NotificationType.TRIP_INVITATION_DECLINED: frozenset(
        {"trip_id", "trip_name", "declined_by_name"}
    ),
    NotificationType.TRIP_CANCELLED: frozenset({"trip_id", "trip_name"}),
    NotificationType.TRIP_MEMBER_REMOVED: frozenset({"trip_id", "trip_name"}),
    NotificationType.TRIP_TIMELINE_REMINDER: frozenset(
        {
            "trip_id",
            "trip_name",
            "activity_id",
            "activity_title",
            "section_label",
            "activity_date",
            "activity_time",
            "location_label",
        }
    ),
}


# Trip notifications may carry the trip's IANA zone, captured at creation, so
# clients can show absolute times in trip-local time. Older rows lack it.
_TRIP_NOTIFICATION_TYPES = frozenset(
    {
        NotificationType.TRIP_INVITATION,
        NotificationType.TRIP_INVITATION_ACCEPTED,
        NotificationType.TRIP_INVITATION_DECLINED,
        NotificationType.TRIP_CANCELLED,
        NotificationType.TRIP_MEMBER_REMOVED,
        NotificationType.TRIP_TIMELINE_REMINDER,
    }
)
NOTIFICATION_OPTIONAL_PAYLOAD_KEYS = {
    type_value: frozenset({"trip_timezone"}) for type_value in _TRIP_NOTIFICATION_TYPES
}


def _normalize_notification_type(notification_type):
    """Return the string value for NotificationType enum members."""
    return (
        notification_type.value
        if isinstance(notification_type, NotificationType)
        else notification_type
    )


def validate_notification_payload(notification_type, payload):
    """Validate payload shape for a notification type at runtime."""
    type_value = _normalize_notification_type(notification_type)
    if type_value not in NOTIFICATION_PAYLOAD_SCHEMAS:
        raise NotificationPayloadValidationError(
            f"Unsupported notification type: {type_value}"
        )

    normalized_payload = {} if payload is None else payload
    if not isinstance(normalized_payload, dict):
        raise NotificationPayloadValidationError(
            "Notification payload must be a JSON object."
        )

    expected_keys = NOTIFICATION_PAYLOAD_SCHEMAS[type_value]
    optional_keys = NOTIFICATION_OPTIONAL_PAYLOAD_KEYS.get(type_value, frozenset())
    payload_keys = set(normalized_payload.keys())
    missing_keys = expected_keys - payload_keys
    extra_keys = payload_keys - expected_keys - optional_keys
    if missing_keys:
        raise NotificationPayloadValidationError(
            "Notification payload is missing required keys: "
            + ", ".join(sorted(missing_keys))
        )
    if extra_keys:
        raise NotificationPayloadValidationError(
            "Notification payload has unexpected keys: "
            + ", ".join(sorted(extra_keys))
        )

    invalid_string_keys = [
        key for key in sorted(expected_keys | (optional_keys & payload_keys))
        if not isinstance(normalized_payload[key], str)
    ]
    if invalid_string_keys:
        raise NotificationPayloadValidationError(
            "Notification payload values must be strings: "
            + ", ".join(invalid_string_keys)
        )

    return normalized_payload


# -------- Payload Builders --------


def _build_actor_payload(user):
    """Minimal actor representation for notification payloads."""
    if user is None:
        return None
    return {
        "id": str(user.id),
        "display_name": user.display_name,
        "identify_tag": user.identify_tag,
    }


def resolve_trip_invitation_statuses(
    notifications,
    *,
    recipient_id,
) -> dict[uuid.UUID, str]:
    """Resolve output-only invitation statuses for a notification collection.

    Notification records intentionally retain their original JSON payload. The
    current invitation status is joined at read time so accepted, declined, or
    cancelled invitations cannot become actionable again after a refresh.

    The lookup is fail-closed: malformed legacy payloads and references that do
    not belong to the notification recipient are omitted from the result.
    """
    from trips.models import (
        InvitationStatus,
        MemberStatus,
        TripInvitation,
        TripMember,
        TripStatus,
    )

    parsed_by_notification_id: dict[uuid.UUID, tuple[uuid.UUID, uuid.UUID]] = {}
    invitation_ids: set[uuid.UUID] = set()

    for notification in notifications:
        if notification.type != NotificationType.TRIP_INVITATION:
            continue
        if notification.recipient_id != recipient_id:
            continue

        try:
            payload = validate_notification_payload(
                NotificationType.TRIP_INVITATION,
                notification.payload,
            )
            invitation_id = uuid.UUID(payload["invitation_id"])
            trip_id = uuid.UUID(payload["trip_id"])
        except (NotificationPayloadValidationError, TypeError, ValueError):
            continue

        parsed_by_notification_id[notification.id] = (invitation_id, trip_id)
        invitation_ids.add(invitation_id)

    if not invitation_ids:
        return {}

    active_membership = TripMember.objects.filter(
        trip_id=OuterRef("trip_id"),
        user_id=OuterRef("invitee_id"),
        status=MemberStatus.ACTIVE,
    )
    invitations = {
        row["id"]: row
        for row in (
            TripInvitation.objects.filter(
                id__in=invitation_ids,
                invitee_id=recipient_id,
            )
            .annotate(invitee_is_active=Exists(active_membership))
            .values(
                "id",
                "trip_id",
                "status",
                "trip__status",
                "invitee_is_active",
            )
        )
    }

    valid_statuses = set(InvitationStatus.values)
    terminal_trip_statuses = {TripStatus.COMPLETED, TripStatus.CANCELLED}
    resolved: dict[uuid.UUID, str] = {}

    for notification_id, (invitation_id, payload_trip_id) in (
        parsed_by_notification_id.items()
    ):
        invitation = invitations.get(invitation_id)
        if invitation is None or invitation["trip_id"] != payload_trip_id:
            continue

        invitation_status = invitation["status"]
        if invitation_status not in valid_statuses:
            continue
        if invitation_status == InvitationStatus.PENDING:
            if invitation["trip__status"] in terminal_trip_statuses:
                invitation_status = InvitationStatus.CANCELLED
            elif invitation["invitee_is_active"]:
                invitation_status = InvitationStatus.ACCEPTED

        resolved[notification_id] = invitation_status

    return resolved


def _build_serialized_payload(notification, invitation_status: str | None) -> dict:
    """Copy persisted JSON and add safe, server-derived output fields."""
    payload = (
        dict(notification.payload)
        if isinstance(notification.payload, dict)
        else {}
    )

    if notification.type != NotificationType.TRIP_INVITATION:
        return payload

    # Never trust a legacy/persisted value for this output-only field.
    payload.pop("invitation_status", None)
    if invitation_status is None:
        # All malformed, missing, mismatched, and foreign references collapse
        # to the same neutral representation.
        return {}

    payload["invitation_status"] = invitation_status
    return payload


def build_notification_payload(
    notification,
    *,
    invitation_status: str | None = None,
):
    """Single source of truth for notification serialization.

    Used by both the REST serializer and WebSocket message builder.
    """
    return {
        "id": str(notification.id),
        "notification_type": notification.type,
        "actor": _build_actor_payload(notification.actor),
        "payload": _build_serialized_payload(notification, invitation_status),
        "is_read": notification.read_at is not None,
        "read_at": (
            notification.read_at.isoformat() if notification.read_at else None
        ),
        "created_at": notification.created_at.isoformat(),
    }


def build_ws_notification_message(notification):
    """Format a notification for WebSocket transport.

    The outer ``type`` field is used by wsManager for routing.
    The inner ``notification`` dict carries the business payload.
    """
    invitation_statuses = resolve_trip_invitation_statuses(
        [notification],
        recipient_id=notification.recipient_id,
    )
    return {
        "type": "notification",
        "event": "created",
        "notification": build_notification_payload(
            notification,
            invitation_status=invitation_statuses.get(notification.id),
        ),
    }


# -------- Service Functions --------


def _ws_notification_push(notification):
    return {"type": "notification_push", "data": build_ws_notification_message(notification)}


def create_trip_cancellation_notifications(*, recipient_ids, actor, payload):
    """Write in membership order inside the trip transaction. Cancellations have no Web Push."""
    kind = NotificationType.TRIP_CANCELLED.value
    validated = validate_notification_payload(kind, payload)
    notes = Notification.objects.bulk_create([
        Notification(recipient_id=pk, actor=actor, type=kind, payload=validated)
        for pk in recipient_ids
    ], batch_size=500)

    async def send_all():
        for note in notes:
            try:
                await get_channel_layer().group_send(
                    f"notifications_{note.recipient_id}", _ws_notification_push(note),
                )
            except Exception:
                logger.exception("Failed to push notification %s via WebSocket", note.pk)

    def publish():
        # Resolve any deferred actor fields before entering the async loop.
        if actor.get_deferred_fields():
            _build_actor_payload(actor)
        async_to_sync(send_all)()

    if notes:
        transaction.on_commit(publish, robust=True)


def create_notification(recipient, notification_type, payload=None, actor=None):
    """Persist once, then publish realtime and stage eligible device alerts after commit."""
    type_value = _normalize_notification_type(notification_type)
    validated_payload = validate_notification_payload(type_value, payload)
    with transaction.atomic():
        notification = Notification.objects.create(
            recipient=recipient,
            actor=actor,
            type=type_value,
            payload=validated_payload,
        )

        def _push_ws():
            try:
                channel_layer = get_channel_layer()
                async_to_sync(channel_layer.group_send)(
                    f"notifications_{recipient.id}", _ws_notification_push(notification),
                )
            except Exception:
                logger.error(
                    "Failed to push notification %s via WebSocket",
                    notification.id,
                    exc_info=True,
                )

        transaction.on_commit(_push_ws)
        transaction.on_commit(lambda: stage_push(notification), robust=True)
    return notification


async def _publish_reminders(notifications: tuple[Notification, ...]) -> None:
    # Only reminders use this path. Their WebSocket payload needs no ORM reads.
    for note in notifications:
        try:
            await get_channel_layer().group_send(
                f"notifications_{note.recipient_id}",
                {"type": "notification_push", "data": build_ws_notification_message(note)},
            )
        except Exception:
            logger.exception("Failed to push notification %s via WebSocket", note.pk)


@transaction.atomic(savepoint=False)
def create_timeline_reminder_notifications(
    groups: Iterable[tuple[list[uuid.UUID], dict[str, str]]],
) -> int:
    """Persist in reminder/member order and publish each chunk after commit."""
    kind = NotificationType.TRIP_TIMELINE_REMINDER.value

    def rows():
        for recipient_ids, payload in groups:
            validated = validate_notification_payload(kind, payload)
            for recipient_id in recipient_ids:
                yield Notification(recipient_id=recipient_id, type=kind, payload=validated)

    count = 0
    for batch in batched(rows(), 500):
        Notification.objects.bulk_create(batch)
        transaction.on_commit(
            lambda notes=batch: async_to_sync(_publish_reminders)(notes), robust=True,
        )
        transaction.on_commit(lambda notes=batch: stage_reminder_pushes(notes), robust=True)
        count += len(batch)
    return count


def push_eligible(note, device):
    """Recheck live access both at delivery and when opening a device alert."""
    from trips.models import (
        InvitationStatus,
        MemberStatus,
        TimelineActivity,
        TimelineActivityStatus,
        TripStatus,
    )

    user = device.user
    if (
        note.recipient_id != user.pk or note.read_at or not user.is_active
        or not user.email_verified or not user.is_profile_completed
        or device.auth_version != user.auth_version or device.expires_at <= timezone.now()
    ):
        return False
    if note.type == NotificationType.TRIP_INVITATION:
        statuses = resolve_trip_invitation_statuses([note], recipient_id=user.pk)
        return statuses.get(note.pk) == InvitationStatus.PENDING
    if note.type != NotificationType.TRIP_TIMELINE_REMINDER:
        return False
    try:
        trip_id = uuid.UUID(note.payload["trip_id"])
        activity_id = uuid.UUID(note.payload["activity_id"])
    except (TypeError, ValueError, KeyError, AttributeError):
        return False
    return TimelineActivity.objects.filter(
        pk=activity_id, trip_id=trip_id,
        status__in=[TimelineActivityStatus.UPCOMING, TimelineActivityStatus.IN_PROGRESS],
        trip__status__in=[TripStatus.PLANNING, TripStatus.ONGOING],
        trip__memberships__user=user, trip__memberships__status=MemberStatus.ACTIVE,
    ).exists()


def can_open_push(user, *, device_id, notification_id):
    device = PushDevice.objects.filter(pk=device_id, user=user).first()
    note = Notification.objects.filter(pk=notification_id, recipient=user).first()
    return bool(device and note and push_eligible(note, device))


def get_recipient_notification(notification_id, user):
    """Return one notification owned by ``user``.

    Foreign and missing IDs raise the same error so the endpoint cannot be
    used to probe other accounts' notifications.
    """
    try:
        return Notification.objects.select_related("actor").get(
            pk=notification_id, recipient=user
        )
    except Notification.DoesNotExist:
        raise NotificationNotFoundError("Notification not found.")


def mark_notification_read(notification_id, user):
    """Mark a single notification as read. Idempotent.

    Uses atomic filter-update to prevent duplicate WS events when
    concurrent requests mark the same notification.
    Pushes a WS event so other connected clients sync read state.
    """
    try:
        notification = Notification.objects.get(pk=notification_id, recipient=user)
    except Notification.DoesNotExist:
        raise NotificationNotFoundError("Notification not found.")

    if notification.read_at is not None:
        return notification

    # Keep the write and commit hook registration in one transaction boundary.
    with transaction.atomic():
        # Atomic: only one concurrent request will match the filter
        updated = Notification.objects.filter(
            pk=notification_id, recipient=user, read_at__isnull=True
        ).update(read_at=timezone.now())

        notification.refresh_from_db()

        if updated == 0:
            # Another request already marked it — return idempotent, no WS push
            return notification

        def _push_read():
            try:
                channel_layer = get_channel_layer()
                async_to_sync(channel_layer.group_send)(
                    f"notifications_{user.id}",
                    {
                        "type": "notification_push",
                        "data": {
                            "type": "notification",
                            "event": "read",
                            "notification_ids": [str(notification.id)],
                        },
                    },
                )
            except Exception:
                logger.error(
                    "Failed to push read event via WebSocket for notification %s",
                    notification.id,
                    exc_info=True,
                )

        transaction.on_commit(_push_read)
    return notification


def mark_all_notifications_read(user):
    """Mark all unread notifications as read for a user.

    Pushes a WS event so other connected clients sync read state.
    Returns the number of notifications updated.
    """
    with transaction.atomic():
        count = Notification.objects.filter(
            recipient=user, read_at__isnull=True
        ).update(read_at=timezone.now())

        if count > 0:
            def _push_read_all():
                try:
                    channel_layer = get_channel_layer()
                    async_to_sync(channel_layer.group_send)(
                        f"notifications_{user.id}",
                        {
                            "type": "notification_push",
                            "data": {
                                "type": "notification",
                                "event": "read_all",
                            },
                        },
                    )
                except Exception:
                    logger.error(
                        "Failed to push read_all event via WebSocket for user %s",
                        user.id,
                        exc_info=True,
                    )

            transaction.on_commit(_push_read_all)
    return count
