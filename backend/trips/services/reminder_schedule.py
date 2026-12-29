from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo

from django.contrib.postgres.aggregates import ArrayAgg
from django.db.models import QuerySet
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


def _future_reminder_times(
    activity: TimelineActivity, offsets: list[int],
) -> Iterator[tuple[int, datetime]]:
    if not offsets:
        return

    activity_start_utc = _activity_start_utc(activity)
    if activity_start_utc is None:
        return

    now = timezone.now()
    for offset in sorted(set(offsets), reverse=True):
        due_at_utc = activity_start_utc - timedelta(minutes=offset)
        if due_at_utc > now:
            yield offset, due_at_utc


def replace_unsent_activity_reminders(activity: TimelineActivity, offsets: list[int]) -> None:
    """Replace unsent reminder rows for an activity, preserving sent history."""
    activity.reminders.filter(sent_at__isnull=True).delete()
    for offset, due_at_utc in _future_reminder_times(activity, offsets):
        TimelineActivityReminder.objects.get_or_create(
            activity=activity,
            offset_minutes_before=offset,
            due_at_utc=due_at_utc,
        )


def regenerate_unsent_activity_reminders(activity: TimelineActivity) -> None:
    replace_unsent_activity_reminders(activity, _configured_reminder_offsets(activity))


def _regenerate_unsent_reminders(activities: QuerySet[TimelineActivity]) -> None:
    """The caller holds the trip lock through replacement, serializing with dispatch."""
    scheduled = (
        activities.filter(reminders__isnull=False, reminders__sent_at__isnull=True)
        .select_related("trip", "section")
        .only("time_mode", "start_time", "trip__timezone", "section__section_date")
        .annotate(offsets=ArrayAgg("reminders__offset_minutes_before"))
        .order_by("position", "created_at")
    )
    if not scheduled:
        return

    TimelineActivityReminder.objects.filter(activity__in=activities, sent_at__isnull=True).delete()
    # A sent row may already own the new (activity, offset, due time).
    TimelineActivityReminder.objects.bulk_create([
        TimelineActivityReminder(activity_id=activity.pk, offset_minutes_before=offset, due_at_utc=due)
        for activity in scheduled
        for offset, due in _future_reminder_times(activity, activity.offsets)
    ], batch_size=1000, ignore_conflicts=True)


def regenerate_unsent_section_reminders(section: TimelineSection) -> None:
    _regenerate_unsent_reminders(section.activities.all())


def regenerate_unsent_trip_reminders(trip: Trip) -> None:
    _regenerate_unsent_reminders(trip.timeline_activities.all())
