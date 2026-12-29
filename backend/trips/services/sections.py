from __future__ import annotations

from datetime import date, timedelta

from django.db import IntegrityError, transaction
from django.db.models import prefetch_related_objects

from realtime.trip_tabs import invalidate_trip_tab
from trips.models import TimelineSection, Trip

from .access import _ensure_captain_can_mutate, _get_locked_trip
from .errors import (
    TimelineSectionDateConflictError,
    TimelineSectionNotEmptyError,
    TimelineSectionNotFoundError,
)
from .queries import _timeline_activities_prefetch
from .reminder_schedule import regenerate_unsent_section_reminders

_TIMELINE_STARTER_DAY_COUNT = 2


def _ensure_section_date_available(
    trip: Trip,
    section_date,
    *,
    exclude_section_id=None,
) -> None:
    sections = TimelineSection.objects.filter(trip=trip, section_date=section_date)
    if exclude_section_id is not None:
        sections = sections.exclude(pk=exclude_section_id)
    if sections.exists():
        raise TimelineSectionDateConflictError("This date already has a timeline day.")


def _starter_timeline_dates(trip: Trip) -> list[date]:
    current = trip.start_date
    dates = []
    while current <= trip.end_date and len(dates) < _TIMELINE_STARTER_DAY_COUNT:
        dates.append(current)
        current = current + timedelta(days=1)
    return dates


def seed_starter_timeline_days(trip: Trip) -> None:
    """Create the initial starter days for a trip without mutating existing days."""
    with transaction.atomic():
        trip = Trip.objects.select_for_update().get(pk=trip.pk)
        if not trip.start_date or not trip.end_date:
            return

        existing_dates = set(
            TimelineSection.objects
            .select_for_update()
            .filter(trip=trip)
            .values_list("section_date", flat=True)
        )

        for index, current in enumerate(_starter_timeline_dates(trip), start=1):
            if current in existing_dates:
                continue
            try:
                TimelineSection.objects.create(
                    trip=trip,
                    section_date=current,
                    label=f"Day {index}",
                    is_label_custom=False,
                    position=0,
                )
                existing_dates.add(current)
            except IntegrityError as exc:
                raise TimelineSectionDateConflictError(
                    "This date already has a timeline day."
                ) from exc


def create_timeline_day(trip_id, *, actor, section_date, label) -> tuple[Trip, TimelineSection]:
    """Create a custom timeline day. Captain only."""
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        _ensure_section_date_available(trip, section_date)
        try:
            section = TimelineSection.objects.create(
                trip=trip,
                section_date=section_date,
                label=label,
                is_label_custom=True,
                position=0,
                created_by=actor,
                updated_by=actor,
            )
        except IntegrityError as exc:
            raise TimelineSectionDateConflictError(
                "This date already has a timeline day."
            ) from exc
        invalidate_trip_tab(trip.id, "timeline")
    return trip, section

_UNSET_TIMELINE = object()


def patch_section(
    trip_id,
    section_id,
    *,
    actor,
    label=_UNSET_TIMELINE,
    section_date=_UNSET_TIMELINE,
) -> tuple[Trip, TimelineSection]:
    """Patch a timeline day date and/or label."""
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            section = TimelineSection.objects.select_for_update().get(pk=section_id, trip=trip)
        except TimelineSection.DoesNotExist:
            raise TimelineSectionNotFoundError("Section not found.")

        old_date = section.section_date
        final_date = section.section_date if section_date is _UNSET_TIMELINE else section_date
        date_changed = final_date != old_date
        if date_changed:
            _ensure_section_date_available(
                trip,
                final_date,
                exclude_section_id=section.id,
            )

        final_label = section.label if label is _UNSET_TIMELINE else label
        section.section_date = final_date
        section.label = final_label
        section.is_label_custom = True
        section.updated_by = actor
        try:
            section.save(
                update_fields=[
                    "section_date",
                    "label",
                    "is_label_custom",
                    "updated_by",
                    "updated_at",
                ]
            )
        except IntegrityError as exc:
            raise TimelineSectionDateConflictError(
                "This date already has a timeline day."
            ) from exc
        if date_changed:
            regenerate_unsent_section_reminders(section)
        # Read the updated schedule while the trip lock still protects the response.
        prefetch_related_objects([section], _timeline_activities_prefetch(trip))
        invalidate_trip_tab(trip.id, "timeline")
    return trip, section


def delete_section(trip_id, section_id, *, actor) -> None:
    """Delete an empty timeline day. Captain only."""
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            section = TimelineSection.objects.select_for_update().get(pk=section_id, trip=trip)
        except TimelineSection.DoesNotExist:
            raise TimelineSectionNotFoundError("Section not found.")
        if section.activities.count() > 0:
            raise TimelineSectionNotEmptyError("Cannot delete a section that still contains activities.")
        section.delete()
        invalidate_trip_tab(trip.id, "timeline")
