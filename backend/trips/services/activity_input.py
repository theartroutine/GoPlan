from __future__ import annotations

from datetime import datetime, time
from decimal import Decimal
from uuid import UUID

from django.utils.dateparse import parse_datetime, parse_time
from rest_framework import serializers as drf_serializers

from trips.models import TimelineActivityTimeMode, TimelineLocationMode


def _validate_activity_reminder_offsets_allowed(time_mode: str, offsets) -> None:
    if time_mode in (
        TimelineActivityTimeMode.ALL_DAY,
        TimelineActivityTimeMode.FLEXIBLE,
    ) and offsets:
        raise drf_serializers.ValidationError(
            {"reminder_offsets_minutes": f"{time_mode} activities cannot have reminders."}
        )


def _validate_activity_final_invariants(
    *,
    time_mode: str,
    start_time,
    end_time,
    system_type: str,
    custom_type_id,
    location_mode: str,
    place,
    reminder_offsets,
) -> None:
    from trips.serializers import (
        _validate_activity_location,
        _validate_activity_time_fields,
        _validate_activity_type_selection,
        _validate_reminder_offsets,
    )

    if time_mode not in TimelineActivityTimeMode.values:
        raise drf_serializers.ValidationError({"time_mode": "Unknown time_mode."})
    if location_mode not in TimelineLocationMode.values:
        raise drf_serializers.ValidationError({"location_mode": "Unknown location_mode."})
    _validate_activity_time_fields(time_mode, start_time, end_time)
    _validate_reminder_offsets(reminder_offsets)
    _validate_activity_reminder_offsets_allowed(time_mode, reminder_offsets)
    _validate_activity_type_selection(system_type, custom_type_id)
    _validate_activity_location(location_mode, place)

_LEGACY_TIMELINE_SYSTEM_TYPES = {
    "DINING": "FOOD",
    "TRANSPORT": "TRANSPORTATION",
    "NIGHTLIFE": "OTHER",
}

_LEGACY_TIMELINE_TIME_MODES = {
    "ANCHOR": "AT_TIME",
}

_LEGACY_TIMELINE_ASSIGNEE_SCOPES = {
    "GROUP": "EVERYONE",
}


def _normalize_timeline_patch_clock(value):
    if value is None or isinstance(value, time):
        return value
    if isinstance(value, datetime):
        return value.time().replace(tzinfo=None, microsecond=0)
    if not isinstance(value, str):
        return value
    parsed_datetime = parse_datetime(value)
    if parsed_datetime is not None:
        return parsed_datetime.time().replace(tzinfo=None, microsecond=0)
    parsed = parse_time(value)
    return parsed.replace(tzinfo=None, microsecond=0) if parsed is not None else value


def normalize_timeline_activity_input(data: dict) -> dict:
    """Normalize legacy timeline values before schema or domain validation."""
    normalized = dict(data)
    system_type = normalized.get("system_type")
    if system_type in _LEGACY_TIMELINE_SYSTEM_TYPES:
        normalized["system_type"] = _LEGACY_TIMELINE_SYSTEM_TYPES[system_type]
    time_mode = normalized.get("time_mode")
    if time_mode in _LEGACY_TIMELINE_TIME_MODES:
        normalized["time_mode"] = _LEGACY_TIMELINE_TIME_MODES[time_mode]
    assignee_scope = normalized.get("assignee_scope")
    if assignee_scope in _LEGACY_TIMELINE_ASSIGNEE_SCOPES:
        normalized["assignee_scope"] = _LEGACY_TIMELINE_ASSIGNEE_SCOPES[
            assignee_scope
        ]
    for field in ("start_time", "end_time"):
        if field in normalized:
            normalized[field] = _normalize_timeline_patch_clock(normalized[field])
    return normalized


def timeline_json_value(value):
    """Convert normalized timeline values into JSON-safe canonical values."""
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, time):
        return value.replace(tzinfo=None, microsecond=0).isoformat()
    if isinstance(value, (Decimal, UUID)):
        return str(value)
    if isinstance(value, dict):
        return {key: timeline_json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [timeline_json_value(item) for item in value]
    return value
