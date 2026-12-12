from __future__ import annotations

from datetime import datetime, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo

from django.utils import timezone

from trips.models import (
    TimelineActivity,
    TimelineActivityReminder,
    TimelineActivityTimeMode,
    TimelineSection,
    Trip,
)


def _activity_supports_reminders(activity: TimelineActivity) -> bool:
    return activity.time_mode in (
        TimelineActivityTimeMode.AT_TIME,
        TimelineActivityTimeMode.TIME_RANGE,
    ) and activity.start_time is not None


def _activity_start_utc(activity: TimelineActivity):
    if not _activity_supports_reminders(activity):
        return None
    local_start = datetime.combine(
        activity.section.section_date,
        activity.start_time,
        tzinfo=ZoneInfo(activity.trip.timezone),
    )
    return local_start.astimezone(dt_timezone.utc)


def _configured_reminder_offsets(activity: TimelineActivity) -> list[int]:
    return sorted(
        set(
            activity.reminders
            .filter(sent_at__isnull=True)
            .values_list("offset_minutes_before", flat=True)
        ),
        reverse=True,
    )


def replace_unsent_activity_reminders(activity: TimelineActivity, offsets: list[int]) -> None:
    """Replace unsent reminder rows for an activity, preserving sent history."""
    activity.reminders.filter(sent_at__isnull=True).delete()
    if not offsets or not _activity_supports_reminders(activity):
        return

    activity_start_utc = _activity_start_utc(activity)
    if activity_start_utc is None:
        return

    now = timezone.now()
    for offset in sorted(set(offsets), reverse=True):
        due_at_utc = activity_start_utc - timedelta(minutes=offset)
        if due_at_utc <= now:
            continue
        TimelineActivityReminder.objects.get_or_create(
            activity=activity,
            offset_minutes_before=offset,
            due_at_utc=due_at_utc,
        )


def regenerate_unsent_activity_reminders(activity: TimelineActivity) -> None:
    replace_unsent_activity_reminders(activity, _configured_reminder_offsets(activity))


def regenerate_unsent_section_reminders(section: TimelineSection) -> None:
    activities = (
        section.activities
        .select_related("trip", "section")
        .prefetch_related("reminders")
    )
    for activity in activities:
        regenerate_unsent_activity_reminders(activity)


def regenerate_unsent_trip_reminders(trip: Trip) -> None:
    activities = (
        trip.timeline_activities
        .select_related("trip", "section")
        .prefetch_related("reminders")
    )
    for activity in activities:
        regenerate_unsent_activity_reminders(activity)
