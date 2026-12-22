from __future__ import annotations

from django.db import transaction

from realtime.trip_tabs import invalidate_trip_tab
from trips.models import (
    MemberStatus,
    TimelineActivity,
    TimelineActivityAssigneeScope,
    TimelineActivityStatus,
    TripMember,
    TripRole,
    TripStatus,
)

from .access import _assert_not_terminal, _get_locked_trip
from .errors import (
    NotTripMemberError,
    StatusTransitionError,
    TimelineActivityNotFoundError,
    TripPermissionError,
    TripServiceError,
)

_CAPTAIN_ACTIVITY_STATUS_TARGETS = {
    TimelineActivityStatus.UPCOMING: {
        TimelineActivityStatus.IN_PROGRESS,
        TimelineActivityStatus.DONE,
        TimelineActivityStatus.CANCELLED,
    },
    TimelineActivityStatus.IN_PROGRESS: {
        TimelineActivityStatus.UPCOMING,
        TimelineActivityStatus.DONE,
        TimelineActivityStatus.CANCELLED,
    },
    TimelineActivityStatus.DONE: {
        TimelineActivityStatus.IN_PROGRESS,
        TimelineActivityStatus.UPCOMING,
        TimelineActivityStatus.CANCELLED,
    },
    TimelineActivityStatus.CANCELLED: {TimelineActivityStatus.UPCOMING},
}

_ASSIGNEE_ACTIVITY_STATUS_TARGETS = {
    TimelineActivityStatus.UPCOMING: {TimelineActivityStatus.IN_PROGRESS},
    TimelineActivityStatus.IN_PROGRESS: {
        TimelineActivityStatus.UPCOMING,
        TimelineActivityStatus.DONE,
    },
    TimelineActivityStatus.DONE: set(),
    TimelineActivityStatus.CANCELLED: set(),
}


def _assert_activity_status_update_allowed(
    activity: TimelineActivity,
    *,
    membership: TripMember,
    actor,
    status: str,
) -> None:
    if membership.role == TripRole.CAPTAIN:
        if status == activity.status:
            return
        allowed_targets = _CAPTAIN_ACTIVITY_STATUS_TARGETS.get(activity.status, set())
        if status not in allowed_targets:
            raise StatusTransitionError("This activity status transition is not allowed.")
        return

    actor_is_assigned = (
        activity.assignee_scope == TimelineActivityAssigneeScope.EVERYONE
        or (
            activity.assignee_scope == TimelineActivityAssigneeScope.USER
            and activity.assignee_user_id == actor.id
        )
    )
    if not actor_is_assigned:
        raise TripPermissionError(
            "Only the captain or assigned member can update this activity status."
        )
    if status == activity.status:
        return
    allowed_targets = _ASSIGNEE_ACTIVITY_STATUS_TARGETS.get(activity.status, set())
    if status not in allowed_targets:
        raise TripPermissionError(
            "Assigned members cannot perform this activity status transition."
        )


def can_update_timeline_activity_status(
    activity: TimelineActivity | None,
    *,
    membership: TripMember | None,
    actor,
    status: str,
) -> bool:
    """Apply the status rules to rows the caller has just read, without queries."""
    if activity is None or membership is None or not status:
        return False
    # Refuse rows that do not belong together before the role is trusted.
    if (
        membership.status != MemberStatus.ACTIVE
        or membership.user_id != getattr(actor, "id", None)
        or membership.trip_id != activity.trip_id
    ):
        return False
    if membership.trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
        return False

    try:
        _assert_activity_status_update_allowed(
            activity,
            membership=membership,
            actor=actor,
            status=status,
        )
    except TripServiceError:
        return False
    return True


def update_timeline_activity_status(trip_id, activity_id, *, actor, status: str) -> TimelineActivity:
    """Update operational activity status. Captain follows full state machine; assignee has limited transitions."""
    with transaction.atomic():
        trip = _get_locked_trip(trip_id, actor=actor)
        try:
            membership = TripMember.objects.get(
                trip=trip, user=actor, status=MemberStatus.ACTIVE
            )
        except TripMember.DoesNotExist:
            raise NotTripMemberError("You are not an active member of this trip.")

        _assert_not_terminal(trip)
        try:
            activity = TimelineActivity.objects.select_for_update().get(pk=activity_id, trip=trip)
        except TimelineActivity.DoesNotExist:
            raise TimelineActivityNotFoundError("Activity not found.")

        _assert_activity_status_update_allowed(
            activity,
            membership=membership,
            actor=actor,
            status=status,
        )

        if status == activity.status:
            return activity

        activity.status = status
        activity.updated_by = actor
        activity.save(update_fields=["status", "updated_by", "updated_at"])
        invalidate_trip_tab(trip.id, "timeline")
    return activity
