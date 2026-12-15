from __future__ import annotations

from django.db import transaction
from django.db.transaction import TransactionManagementError

from trips.models import (
    MemberStatus,
    Trip,
    TripMember,
    TripRole,
    TripStatus,
)

from .errors import (
    NotTripCaptainError,
    TripNotFoundError,
    TripPermissionError,
    TripTerminalError,
)


def _assert_captain(trip, actor):
    """Raise TripPermissionError if actor is not ACTIVE captain of trip."""
    membership = TripMember.objects.filter(
        trip=trip,
        user=actor,
        status=MemberStatus.ACTIVE,
    ).first()
    if membership is None:
        raise TripNotFoundError("Trip not found.")
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")


def _assert_not_terminal(trip):
    """Raise TripTerminalError if trip is in a terminal state."""
    if trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
        raise TripTerminalError("This trip is in a terminal state. No further changes are allowed.")


def _get_active_trip_membership_for_update(trip_id, actor) -> tuple[Trip, TripMember]:
    try:
        trip = Trip.objects.select_for_update().get(pk=trip_id)
    except Trip.DoesNotExist:
        raise TripNotFoundError("Trip not found.")

    try:
        membership = TripMember.objects.select_for_update().get(
            trip=trip,
            user=actor,
            status=MemberStatus.ACTIVE,
        )
    except TripMember.DoesNotExist:
        raise TripNotFoundError("Trip not found.")

    return trip, membership


def _get_active_trip_membership_for_share(trip_id, actor) -> tuple[Trip, TripMember]:
    """Hold the trip row FOR SHARE for a read made of several queries.

    Writers take the trip row FOR UPDATE, so a shared lock still keeps them out
    until the read commits, while concurrent readers no longer queue behind each
    other. Access is checked first so outsiders never lock the row.
    """
    connection = transaction.get_connection()
    if not connection.in_atomic_block:
        raise TransactionManagementError("A shared trip lock needs a transaction.")
    _get_visible_trip_membership(trip_id, actor)
    table = connection.ops.quote_name(Trip._meta.db_table)
    column = connection.ops.quote_name(Trip._meta.pk.column)
    locked = list(Trip.objects.raw(f"SELECT * FROM {table} WHERE {column} = %s FOR SHARE", [trip_id]))
    # A writer may have removed the actor while this read waited for the lock.
    membership = TripMember.objects.filter(
        trip_id=trip_id, user=actor, status=MemberStatus.ACTIVE,
    ).first()
    if not locked or membership is None:
        raise TripNotFoundError("Trip not found.")
    membership.trip = locked[0]
    return locked[0], membership


def _ensure_captain_can_mutate(trip, actor):
    membership = TripMember.objects.filter(
        trip=trip,
        user=actor,
        status=MemberStatus.ACTIVE,
    ).first()
    if membership is None:
        raise TripNotFoundError("Trip not found.")
    if membership.role != TripRole.CAPTAIN:
        raise NotTripCaptainError("Only the trip captain can perform this action.")
    _assert_not_terminal(trip)


def _get_visible_trip_membership(trip_id, actor, *, for_update: bool = False) -> tuple[Trip, TripMember]:
    queryset = TripMember.objects.select_related("trip").filter(
        trip_id=trip_id,
        user=actor,
        status=MemberStatus.ACTIVE,
    )
    if for_update:
        queryset = queryset.select_for_update()
    try:
        membership = queryset.get()
    except TripMember.DoesNotExist:
        raise TripNotFoundError("Trip not found.")
    return membership.trip, membership


def _get_locked_trip(trip_id, *, actor=None) -> Trip:
    if actor is not None:
        trip, _membership = _get_active_trip_membership_for_update(
            trip_id,
            actor,
        )
        return trip
    try:
        return Trip.objects.select_for_update().get(pk=trip_id)
    except Trip.DoesNotExist:
        raise TripNotFoundError("Trip not found.")
