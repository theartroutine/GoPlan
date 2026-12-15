from __future__ import annotations

from django.db import transaction

from realtime.trip_tabs import invalidate_trip_tab
from trips.models import (
    TimelineActivity,
    TimelineActivityAssigneeScope,
    TimelineActivityTimeMode,
    TimelineLocationMode,
    TimelineSection,
)

from .access import _ensure_captain_can_mutate, _get_locked_trip
from .activity_planning import plan_timeline_activity_create, plan_timeline_activity_patch
from .errors import (
    RequestAlreadyProcessedError,
    TimelineActivityNotFoundError,
    TimelineSectionNotFoundError,
)
from .reminder_schedule import replace_unsent_activity_reminders


def create_timeline_activity(trip_id, section_id, *, actor, data: dict, request_id=None) -> TimelineActivity:
    """Create an activity in the given section. Captain only.

    A retry by the same actor with the same ``request_id`` returns the activity
    the first call created. The trip lock serializes the lookup with the insert.
    """
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        if request_id is not None:
            previous = TimelineActivity.objects.filter(
                trip=trip, created_by=actor, request_id=request_id,
            ).first()
            if previous is not None:
                if (
                    str(previous.section_id) != str(section_id)
                    or previous.title != data.get("title")
                    or previous.time_mode != data.get("time_mode")
                ):
                    raise RequestAlreadyProcessedError(
                        "This request was already processed. Check the latest timeline."
                    )
                return previous
        try:
            section = TimelineSection.objects.select_for_update().get(pk=section_id, trip=trip)
        except TimelineSection.DoesNotExist:
            raise TimelineSectionNotFoundError("Section not found.")

        plan = plan_timeline_activity_create(
            trip=trip,
            section=section,
            section_id=section.id,
            data=data,
        )
        data = plan.apply_data
        custom_type = plan.final_custom_type
        assignee_scope = data["assignee_scope"]
        assignee_user_id = (
            plan.final_assignee_user.id
            if plan.final_assignee_user is not None
            else None
        )

        place = data.get("place") or {}
        location_mode = data.get("location_mode", TimelineLocationMode.MANUAL)

        activity = TimelineActivity.objects.create(
            trip=trip,
            section=section,
            title=data["title"],
            time_mode=data["time_mode"],
            start_time=data.get("start_time"),
            end_time=data.get("end_time"),
            system_type=data.get("system_type", "") if custom_type is None else "",
            custom_type=custom_type,
            position=section.activities.count(),
            assignee_scope=assignee_scope,
            assignee_user_id=assignee_user_id,
            location_mode=location_mode,
            location_label=data.get("location_label", ""),
            location_note=data.get("location_note", ""),
            place_provider=place.get("provider", "") if location_mode == TimelineLocationMode.STRUCTURED else "",
            place_provider_id=place.get("provider_id", "") if location_mode == TimelineLocationMode.STRUCTURED else "",
            place_title=place.get("title", "") if location_mode == TimelineLocationMode.STRUCTURED else "",
            place_address=place.get("address", "") if location_mode == TimelineLocationMode.STRUCTURED else "",
            place_lat=place.get("lat") if location_mode == TimelineLocationMode.STRUCTURED else None,
            place_lng=place.get("lng") if location_mode == TimelineLocationMode.STRUCTURED else None,
            note=data.get("note", ""),
            meeting_point=data.get("meeting_point", ""),
            contact_name=data.get("contact_name", ""),
            contact_phone=data.get("contact_phone", ""),
            booking_reference=data.get("booking_reference", ""),
            external_link=data.get("external_link", ""),
            request_id=request_id,
            created_by=actor,
            updated_by=actor,
        )
        replace_unsent_activity_reminders(
            activity,
            data.get("reminder_offsets_minutes", []),
        )
        invalidate_trip_tab(trip.id, "timeline")
    return activity


def patch_timeline_activity(trip_id, activity_id, *, actor, data: dict) -> TimelineActivity:
    """Partial update of activity content fields. Captain only."""
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            activity = TimelineActivity.objects.select_for_update().get(pk=activity_id, trip=trip)
        except TimelineActivity.DoesNotExist:
            raise TimelineActivityNotFoundError("Activity not found.")

        plan = plan_timeline_activity_patch(
            trip=trip,
            activity=activity,
            data=data,
        )
        data = plan.apply_data
        should_regenerate_reminders = bool(
            {"time_mode", "start_time", "reminder_offsets_minutes"} & set(data.keys())
        )

        if "custom_type_id" in data:
            if data["custom_type_id"] is None:
                activity.custom_type = None
            else:
                activity.custom_type = plan.final_custom_type
                activity.system_type = ""

        if "system_type" in data:
            if data["system_type"]:
                activity.custom_type = None
                activity.system_type = data["system_type"]
            elif activity.custom_type_id is None:
                activity.system_type = data["system_type"]

        if "assignee_scope" in data or "assignee_user_id" in data:
            assignee_scope = data.get("assignee_scope", activity.assignee_scope)
            if assignee_scope == TimelineActivityAssigneeScope.USER:
                activity.assignee_user = plan.final_assignee_user
            else:
                activity.assignee_user_id = None
            activity.assignee_scope = assignee_scope

        simple_fields = (
            "title", "time_mode", "start_time", "end_time",
            "location_mode", "location_label", "location_note",
            "note", "meeting_point", "contact_name", "contact_phone",
            "booking_reference", "external_link",
        )
        for f in simple_fields:
            if f in data:
                setattr(activity, f, data[f])

        if activity.time_mode in (
            TimelineActivityTimeMode.ALL_DAY,
            TimelineActivityTimeMode.FLEXIBLE,
        ):
            activity.start_time = None
            activity.end_time = None

        if "place" in data:
            place = data["place"] or {}
            location_mode = data.get("location_mode", activity.location_mode)
            if location_mode == TimelineLocationMode.STRUCTURED and place:
                activity.place_provider = place.get("provider", "")
                activity.place_provider_id = place.get("provider_id", "")
                activity.place_title = place.get("title", "")
                activity.place_address = place.get("address", "")
                activity.place_lat = place.get("lat")
                activity.place_lng = place.get("lng")
            else:
                activity.place_provider = ""
                activity.place_provider_id = ""
                activity.place_title = ""
                activity.place_address = ""
                activity.place_lat = None
                activity.place_lng = None
        elif "location_mode" in data and data["location_mode"] == TimelineLocationMode.MANUAL:
            activity.place_provider = ""
            activity.place_provider_id = ""
            activity.place_title = ""
            activity.place_address = ""
            activity.place_lat = None
            activity.place_lng = None

        activity.updated_by = actor
        activity.save()
        if should_regenerate_reminders:
            replace_unsent_activity_reminders(
                activity,
                plan.final_reminder_offsets,
            )
        invalidate_trip_tab(trip.id, "timeline")
    return activity


def delete_timeline_activity(trip_id, activity_id, *, actor) -> None:
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            activity = TimelineActivity.objects.select_for_update().get(pk=activity_id, trip=trip)
        except TimelineActivity.DoesNotExist:
            raise TimelineActivityNotFoundError("Activity not found.")
        activity.delete()
        invalidate_trip_tab(trip.id, "timeline")
