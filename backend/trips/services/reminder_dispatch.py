from __future__ import annotations

from collections import defaultdict

from django.db import transaction
from django.utils import timezone

from notifications.models import NotificationType
from notifications.services import create_notification
from trips.models import (
    MemberStatus,
    TimelineActivityReminder,
    TimelineActivityStatus,
    TripMember,
    TripStatus,
)

_TIMELINE_REMINDER_DISPATCH_TRIP_STATUSES = {
    TripStatus.PLANNING,
    TripStatus.ONGOING,
}


def _timeline_reminder_payload(reminder: TimelineActivityReminder) -> dict[str, str]:
    activity = reminder.activity
    return {
        "trip_id": str(activity.trip_id),
        "trip_name": activity.trip.name,
        "trip_timezone": activity.trip.timezone,
        "activity_id": str(activity.id),
        "activity_title": activity.title,
        "section_label": activity.section.label,
        "activity_date": activity.section.section_date.isoformat(),
        "activity_time": activity.start_time.strftime("%H:%M") if activity.start_time else "",
        "location_label": activity.location_label,
    }

DEFAULT_REMINDER_BATCH_SIZE = 25

DEFAULT_REMINDER_MAX_BATCHES = 4


def dispatch_due_timeline_reminders(
    *,
    now=None,
    batch_size: int = DEFAULT_REMINDER_BATCH_SIZE,
    max_batches: int = DEFAULT_REMINDER_MAX_BATCHES,
) -> int:
    """Commit bounded batches of due reminders and return the notification count."""
    if batch_size < 1 or max_batches < 1:
        raise ValueError("batch_size and max_batches must be positive.")
    now = now or timezone.now()
    due = TimelineActivityReminder.objects.filter(
        sent_at__isnull=True,
        due_at_utc__lte=now,
        activity__status__in=[
            TimelineActivityStatus.UPCOMING,
            TimelineActivityStatus.IN_PROGRESS,
        ],
        activity__trip__status__in=_TIMELINE_REMINDER_DISPATCH_TRIP_STATUSES,
    ).order_by("due_at_utc", "created_at", "pk")

    dispatched = 0
    for _ in range(max_batches):
        with transaction.atomic():
            # Trip edits, cancellations and membership changes lock the trip first.
            # Skip busy trips before taking any locks on their reminders.
            candidates = list(
                due.select_related("activity__trip")
                .only("activity__trip__id")
                .select_for_update(of=("activity__trip",), skip_locked=True)[:batch_size]
            )
            if not candidates:
                break

            # A concurrent edit or dispatch may have committed since the first
            # query took its snapshot. Recheck eligibility under the trip locks.
            reminders = list(
                due.filter(pk__in=[row.pk for row in candidates])
                .select_related("activity__trip", "activity__section")
                .select_for_update(of=("self",), skip_locked=True)
            )
            recipients = defaultdict(list)
            memberships = TripMember.objects.filter(
                trip_id__in={row.activity.trip_id for row in reminders},
                status=MemberStatus.ACTIVE,
            ).select_related("user")
            for membership in memberships:
                recipients[membership.trip_id].append(membership.user)

            for reminder in reminders:
                payload = _timeline_reminder_payload(reminder)
                for recipient in recipients[reminder.activity.trip_id]:
                    create_notification(
                        recipient=recipient,
                        notification_type=NotificationType.TRIP_TIMELINE_REMINDER,
                        payload=payload,
                    )
                    dispatched += 1
            TimelineActivityReminder.objects.filter(
                pk__in=[row.pk for row in reminders]
            ).update(sent_at=now)

        if len(candidates) < batch_size:
            break
    return dispatched
