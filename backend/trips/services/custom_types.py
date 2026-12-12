from __future__ import annotations

from django.db import IntegrityError, transaction

from realtime.trip_tabs import invalidate_trip_tab
from trips.models import TimelineActivity, TimelineCustomType

from .access import _ensure_captain_can_mutate, _get_locked_trip
from .errors import (
    TimelineCustomTypeDuplicateError,
    TimelineCustomTypeInUseError,
    TimelineCustomTypeNotFoundError,
)


def create_custom_type(trip_id, *, actor, name, color_token="slate", icon_key="tag") -> TimelineCustomType:
    from trips.serializers import normalize_custom_type_name

    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)

        normalized = normalize_custom_type_name(name)
        if TimelineCustomType.objects.filter(trip=trip, normalized_name=normalized).exists():
            raise TimelineCustomTypeDuplicateError("A custom type with this name already exists for this trip.")

        try:
            ct = TimelineCustomType.objects.create(
                trip=trip,
                name=name,
                normalized_name=normalized,
                color_token=color_token,
                icon_key=icon_key,
                created_by=actor,
            )
        except IntegrityError:
            raise TimelineCustomTypeDuplicateError("A custom type with this name already exists for this trip.")
        invalidate_trip_tab(trip.id, "timeline")
    return ct


def patch_custom_type(trip_id, type_id, *, actor, data: dict) -> TimelineCustomType:
    from trips.serializers import normalize_custom_type_name

    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            ct = TimelineCustomType.objects.select_for_update().get(pk=type_id, trip=trip)
        except TimelineCustomType.DoesNotExist:
            raise TimelineCustomTypeNotFoundError("Custom type not found.")

        if "name" in data:
            new_name = data["name"]
            new_normalized = normalize_custom_type_name(new_name)
            if new_normalized != ct.normalized_name and TimelineCustomType.objects.filter(
                trip=trip, normalized_name=new_normalized
            ).exclude(pk=ct.pk).exists():
                raise TimelineCustomTypeDuplicateError("A custom type with this name already exists for this trip.")
            ct.name = new_name
            ct.normalized_name = new_normalized
        if "color_token" in data:
            ct.color_token = data["color_token"]
        if "icon_key" in data:
            ct.icon_key = data["icon_key"]
        if "is_active" in data:
            ct.is_active = data["is_active"]
        ct.save()
        invalidate_trip_tab(trip.id, "timeline")
    return ct


def delete_custom_type(trip_id, type_id, *, actor) -> None:
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        _ensure_captain_can_mutate(trip, actor)
        try:
            ct = TimelineCustomType.objects.select_for_update().get(pk=type_id, trip=trip)
        except TimelineCustomType.DoesNotExist:
            raise TimelineCustomTypeNotFoundError("Custom type not found.")
        if TimelineActivity.objects.filter(custom_type=ct).exists():
            raise TimelineCustomTypeInUseError("Custom type is still used by timeline activities.")
        ct.delete()
        invalidate_trip_tab(trip.id, "timeline")
