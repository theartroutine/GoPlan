from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from checklists import services as checklist_services
from documents.services import revoke_departing_shares
from notifications.models import NotificationType
from notifications.services import create_notification
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import (
    MemberStatus,
    TimelineActivity,
    TimelineActivityAssigneeScope,
    Trip,
    TripMember,
    TripRole,
    TripStatus,
)

from .access import (
    _assert_captain,
    _assert_not_terminal,
    _get_active_trip_membership_for_update,
)
from .errors import (
    CannotRemoveSelfError,
    CaptainCannotLeaveError,
    MemberNotFoundError,
    TripNotFoundError,
    TripTerminalError,
)


def remove_member(trip_id, target_user_id, actor) -> TripMember:
    """Captain removes an ACTIVE member. Sets status to REMOVED, records left_at.
    Sends TRIP_MEMBER_REMOVED notification to the removed user.
    """
    with transaction.atomic():
        try:
            trip = Trip.objects.select_for_update().get(pk=trip_id)
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        _assert_captain(trip, actor)
        _assert_not_terminal(trip)

        # Captain cannot remove themselves
        if str(target_user_id) == str(actor.id):
            raise CannotRemoveSelfError("You cannot remove yourself from the trip.")

        try:
            membership = TripMember.objects.select_for_update().get(
                trip=trip, user_id=target_user_id, status=MemberStatus.ACTIVE
            )
        except TripMember.DoesNotExist:
            # The captain still has the trip. A distinct code stops clients from
            # treating a stale roster row as lost access to the whole trip.
            raise MemberNotFoundError("This person is no longer a member of the trip.")

        membership.status = MemberStatus.REMOVED
        membership.left_at = timezone.now()
        membership.save(update_fields=["status", "left_at"])
        revoke_departing_shares(membership)
        from memories.memory_video_services import revoke_departing_memory_shares

        revoke_departing_memory_shares(membership)
        invalidate_trip_tab(trip.id, "trip")
        invalidate_trip_tab(trip.id, "expenses")
        checklist_services.clear_assignments(membership)
        from chat.services import notify_trip_chat_member_removed

        notify_trip_chat_member_removed(
            trip_id=trip.id,
            user_id=target_user_id,
        )
        _clear_activity_assignees_for_user(
            trip=trip,
            user_id=target_user_id,
            updated_by=actor,
        )

        create_notification(
            recipient=membership.user,
            notification_type=NotificationType.TRIP_MEMBER_REMOVED,
            actor=actor,
            payload={
                "trip_id": str(trip.id),
                "trip_name": trip.name,
                "trip_timezone": trip.timezone,
            },
        )

    return membership


def leave_trip(trip_id, actor) -> TripMember:
    """Actor voluntarily leaves the trip. Sets membership status to LEFT, records left_at.
    Captains must hand off their role before leaving.
    Only allowed when trip is PLANNING or ONGOING.
    Actor must be an ACTIVE member.
    """
    with transaction.atomic():
        trip, membership = _get_active_trip_membership_for_update(trip_id, actor)

        # Terminal state guard checked first for consistent ordering with other services
        if trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            raise TripTerminalError("Cannot leave a trip that is completed or cancelled.")

        # Captain cannot leave
        if membership.role == TripRole.CAPTAIN:
            raise CaptainCannotLeaveError("Transfer captaincy to another member in Members before leaving the trip.")

        membership.status = MemberStatus.LEFT
        membership.left_at = timezone.now()
        membership.save(update_fields=["status", "left_at"])
        revoke_departing_shares(membership)
        from memories.memory_video_services import revoke_departing_memory_shares

        revoke_departing_memory_shares(membership)
        invalidate_trip_tab(trip.id, "trip")
        invalidate_trip_tab(trip.id, "expenses")
        checklist_services.clear_assignments(membership)
        from chat.services import notify_trip_chat_member_removed

        notify_trip_chat_member_removed(
            trip_id=trip.id,
            user_id=actor.id,
        )
        _clear_activity_assignees_for_user(
            trip=trip,
            user_id=actor.id,
            updated_by=actor,
        )

    return membership


def _clear_activity_assignees_for_user(*, trip: Trip, user_id, updated_by) -> None:
    TimelineActivity.objects.filter(
        trip=trip,
        assignee_scope=TimelineActivityAssigneeScope.USER,
        assignee_user_id=user_id,
    ).update(
        assignee_scope=TimelineActivityAssigneeScope.NONE,
        assignee_user_id=None,
        updated_by_id=updated_by.id,
        updated_at=timezone.now(),
    )
    invalidate_trip_tab(trip.id, "timeline")
