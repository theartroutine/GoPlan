from __future__ import annotations

from django.db import IntegrityError, transaction
from django.utils import timezone

from expenses.models import SettlementStatus
from notifications.models import NotificationType
from notifications.services import create_notification
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import (
    InvitationStatus,
    MemberStatus,
    Trip,
    TripInvitation,
    TripMember,
    TripRole,
    TripStatus,
)

from .access import _assert_captain, _assert_not_terminal
from .close_out import CloseOutChangedError, close_out_snapshot
from .errors import (
    RequestAlreadyProcessedError,
    SettlementRequiredError,
    StatusTransitionError,
    TripCurrencyLockedError,
    TripDateRangeError,
    TripNotFoundError,
    TripTerminalError,
)
from .reminder_schedule import regenerate_unsent_trip_reminders
from .request_keys import request_digest
from .sections import seed_starter_timeline_days


def create_trip(
    *,
    captain,
    name: str,
    destination: str,
    destination_provider: str = "",
    destination_provider_id: str = "",
    destination_lat=None,
    destination_lng=None,
    destination_country_code: str = "",
    cover_image_url: str = "",
    start_date,
    end_date,
    description: str = "",
    currency_code: str = "VND",
    timezone: str = "Asia/Ho_Chi_Minh",
    budget_estimate=None,
    request_id=None,
) -> Trip:
    """Create a trip and add the creator as CAPTAIN. Auto-generates starter timeline days.

    With a ``request_id``, a retry by the same creator returns the trip the first
    call created instead of a second trip.
    """
    fields = {
        "name": name,
        "destination": destination,
        "destination_provider": destination_provider,
        "destination_provider_id": destination_provider_id,
        "destination_lat": destination_lat,
        "destination_lng": destination_lng,
        "destination_country_code": destination_country_code,
        "cover_image_url": cover_image_url,
        "start_date": start_date,
        "end_date": end_date,
        "description": description,
        "currency_code": currency_code,
        "timezone": timezone,
        "budget_estimate": budget_estimate,
    }
    digest = request_digest(fields) if request_id is not None else None
    if request_id is not None:
        previous = _replay_created_trip(captain, request_id, digest)
        if previous is not None:
            return previous
    try:
        with transaction.atomic():
            trip = Trip.objects.create(
                **fields,
                request_id=request_id,
                request_digest=digest,
                status=TripStatus.PLANNING,
                created_by=captain,
            )
            TripMember.objects.create(
                trip=trip,
                user=captain,
                role=TripRole.CAPTAIN,
                status=MemberStatus.ACTIVE,
            )
            seed_starter_timeline_days(trip)
    except IntegrityError:
        # No trip row exists to lock yet: a concurrent retry with the same key
        # loses on the unique constraint and replays the winner's trip.
        previous = (
            _replay_created_trip(captain, request_id, digest)
            if request_id is not None else None
        )
        if previous is None:
            raise
        return previous
    return trip


def _replay_created_trip(captain, request_id, digest) -> Trip | None:
    trip = Trip.objects.filter(created_by=captain, request_id=request_id).first()
    if trip is None:
        return None
    # Compare with the original request, not the trip's current (possibly edited) fields.
    if (
        trip.request_digest != digest
        or not TripMember.objects.filter(trip=trip, user=captain, status=MemberStatus.ACTIVE).exists()
    ):
        raise RequestAlreadyProcessedError("This request was already processed. Check your trips.")
    return trip

_UNSET = object()

# Editable values clients show from the trip detail. The budget is read with the
# expenses, so a budget-only edit does not need every trip read again.
_DETAIL_FIELDS = (
    "name", "destination", "destination_provider", "destination_provider_id",
    "destination_lat", "destination_lng", "destination_country_code", "cover_image_url",
    "start_date", "end_date", "description", "currency_code", "timezone",
)


def update_trip(trip, *, actor, name=_UNSET, destination=_UNSET,
                destination_provider=_UNSET, destination_provider_id=_UNSET, destination_lat=_UNSET,
                destination_lng=_UNSET, destination_country_code=_UNSET,
                cover_image_url=_UNSET,
                start_date=_UNSET, end_date=_UNSET,
                description=_UNSET, currency_code=_UNSET, timezone=_UNSET, budget_estimate=_UNSET):
    """Partially update trip fields. Only updates fields explicitly passed.
    Sentinel _UNSET distinguishes "not provided" from None (which clears a nullable field).
    """
    with transaction.atomic():
        trip = Trip.objects.select_for_update().get(pk=trip.pk)
        _assert_captain(trip, actor)
        _assert_not_terminal(trip)
        before = {field: getattr(trip, field) for field in _DETAIL_FIELDS}
        old_budget = trip.budget_estimate

        if name is not _UNSET:                       trip.name = name
        if destination is not _UNSET:                trip.destination = destination
        if destination_provider is not _UNSET:       trip.destination_provider = destination_provider
        if destination_provider_id is not _UNSET:    trip.destination_provider_id = destination_provider_id
        if destination_lat is not _UNSET:            trip.destination_lat = destination_lat
        if destination_lng is not _UNSET:            trip.destination_lng = destination_lng
        if destination_country_code is not _UNSET:   trip.destination_country_code = destination_country_code
        if cover_image_url is not _UNSET:            trip.cover_image_url = cover_image_url
        if start_date is not _UNSET:                 trip.start_date = start_date
        if end_date is not _UNSET:                   trip.end_date = end_date
        if trip.end_date < trip.start_date:
            # Callers validate against an earlier read; a concurrent edit to the
            # other date can commit before this lock is taken.
            raise TripDateRangeError("end_date must be on or after start_date.")
        if description is not _UNSET:                trip.description = description
        if currency_code is not _UNSET:
            if currency_code != trip.currency_code:
                # Currency code is the unit of every expense, contribution and
                # settlement transfer. Once the trip has any expense, changing
                # currency would silently mismatch existing rows against new ones.
                from expenses.models import Expense
                if Expense.objects.filter(trip=trip).exists():
                    raise TripCurrencyLockedError(
                        "Cannot change trip currency once expenses exist."
                    )
            trip.currency_code = currency_code
        if timezone is not _UNSET:                   trip.timezone = timezone
        if budget_estimate is not _UNSET:            trip.budget_estimate = budget_estimate

        trip.save()
        if trip.timezone != before["timezone"]:
            regenerate_unsent_trip_reminders(trip)
        if any(getattr(trip, field) != value for field, value in before.items()):
            # Clients also read the timeline and expenses again for this hint.
            invalidate_trip_tab(trip.id, "trip")
        elif trip.budget_estimate != old_budget:
            invalidate_trip_tab(trip.id, "expenses")
    return trip


def start_trip(trip_id, actor, *, request_id=None) -> Trip:
    """Transition PLANNING → ONGOING. Captain only.

    A retry with the ``request_id`` that started the trip, by the same actor,
    returns the current trip instead of a status conflict.
    """
    with transaction.atomic():
        try:
            trip = Trip.objects.select_for_update().get(pk=trip_id)
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        _assert_captain(trip, actor)

        if (
            request_id is not None
            and trip.start_request_id == request_id
            and trip.started_by_id == actor.pk
        ):
            return trip

        if trip.status != TripStatus.PLANNING:
            raise StatusTransitionError("Trip must be in PLANNING status to start.")

        trip.status = TripStatus.ONGOING
        trip.start_request_id = request_id
        trip.started_by = actor
        trip.save(update_fields=["status", "start_request_id", "started_by", "updated_at"])
        invalidate_trip_tab(trip.id, "trip")

    return trip


def complete_trip(trip_id, actor, *, expected_revision=None) -> Trip:
    """Transition ONGOING → COMPLETED. Captain only.
    Auto-cancels any remaining PENDING invitations so a terminal trip
    cannot acquire new members through a stale invite.
    """
    with transaction.atomic():
        try:
            trip = Trip.objects.select_for_update().get(pk=trip_id)
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        _assert_captain(trip, actor)

        if trip.status != TripStatus.ONGOING:
            raise StatusTransitionError("Trip must be in ONGOING status to complete.")

        # Expense creation, finalization and reopening take the same trip lock.
        if trip.expenses.exists() and not trip.settlements.filter(status=SettlementStatus.FINALIZED).exists():
            raise SettlementRequiredError("Finalize the settlement before completing this trip.")
        if expected_revision is not None and close_out_snapshot(trip, actor)["revision"] != expected_revision:
            raise CloseOutChangedError("The trip changed. Review the latest details before completing it.")

        trip.status = TripStatus.COMPLETED
        trip.save(update_fields=["status", "updated_at"])
        invalidate_trip_tab(trip.id, "trip")

        TripInvitation.objects.filter(trip=trip, status=InvitationStatus.PENDING).update(
            status=InvitationStatus.CANCELLED
        )

    return trip


def cancel_trip(trip_id, actor) -> Trip:
    """Transition PLANNING/ONGOING → CANCELLED. Captain only.
    Auto-cancels all PENDING invitations.
    Sends TRIP_CANCELLED notification to all ACTIVE members (excluding captain).
    """
    with transaction.atomic():
        try:
            trip = Trip.objects.select_for_update().get(pk=trip_id)
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        _assert_captain(trip, actor)

        if trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            raise TripTerminalError("This trip is already in a terminal state and cannot be cancelled.")

        trip.status = TripStatus.CANCELLED
        trip.cancelled_at = timezone.now()
        trip.save(update_fields=["status", "cancelled_at", "updated_at"])
        invalidate_trip_tab(trip.id, "trip")

        # Auto-cancel pending invitations
        TripInvitation.objects.filter(trip=trip, status=InvitationStatus.PENDING).update(
            status=InvitationStatus.CANCELLED
        )

        # Notify all active members (except captain)
        active_members = TripMember.objects.filter(
            trip=trip, status=MemberStatus.ACTIVE
        ).exclude(user=actor).select_related("user")

        for membership in active_members:
            create_notification(
                recipient=membership.user,
                notification_type=NotificationType.TRIP_CANCELLED,
                actor=actor,
                payload={
                    "trip_id": str(trip.id),
                    "trip_name": trip.name,
                    "trip_timezone": trip.timezone,
                },
            )

    return trip
