from __future__ import annotations

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from friends.models import Friendship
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

from .access import _assert_captain, _ensure_captain_can_mutate, _get_locked_trip
from .errors import (
    AlreadyActiveTripMemberError,
    AlreadyInvitedError,
    AlreadyMemberError,
    InvitationCancelledError,
    InvitationError,
    InvitationNotFoundError,
    InviteError,
    NotFriendError,
    RequestAlreadyProcessedError,
    TripNotFoundError,
)

User = get_user_model()


def _lock_invitee_friendships(captain, invitee_pks):
    # Unfriending locks the friendship itself, not the trip or the users.
    # Keep each matched pair valid until the whole batch commits.
    pairs = (
        Friendship.objects.select_for_update()
        .filter(
            Q(user_low=captain, user_high_id__in=invitee_pks)
            | Q(user_high=captain, user_low_id__in=invitee_pks)
        )
        .order_by("pk")
        .values_list("user_low_id", "user_high_id")
    )
    return {high if low == captain.pk else low for low, high in pairs}


def get_invitable_friends(trip, captain):
    """Return friends of captain who are not ACTIVE members and have no PENDING invitation."""
    active_member_ids = trip.memberships.filter(
        status=MemberStatus.ACTIVE
    ).values_list("user_id", flat=True)

    pending_invitee_ids = trip.invitations.filter(
        status=InvitationStatus.PENDING
    ).values_list("invitee_id", flat=True)

    excluded_ids = set(list(active_member_ids) + list(pending_invitee_ids))

    friend_ids = Friendship.objects.filter(
        Q(user_low=captain) | Q(user_high=captain)
    ).values_list("user_low_id", "user_high_id")

    eligible = []
    for low_id, high_id in friend_ids:
        fid = high_id if low_id == captain.pk else low_id
        if fid not in excluded_ids:
            eligible.append(fid)

    return User.objects.filter(pk__in=eligible, is_profile_completed=True, is_active=True)


def _response_recipient(trip, invitation, actor):
    """Return who hears about a direct invitation response, or None.

    The inviter keeps hearing while still an ACTIVE member, whatever their role.
    Once they left or were removed, the current ACTIVE captain hears instead.
    Callers hold the trip lock, so departures and handoffs cannot interleave.
    """
    active = TripMember.objects.filter(trip=trip, status=MemberStatus.ACTIVE).select_related("user")
    recipient = (
        invitation.inviter
        if active.filter(user=invitation.inviter_id).exists()
        else getattr(active.filter(role=TripRole.CAPTAIN).first(), "user", None)
    )
    return None if recipient is None or recipient.pk == actor.pk else recipient


def _assert_invitation_pending(invitation):
    if invitation.status == InvitationStatus.CANCELLED:
        raise InvitationCancelledError("This invitation is no longer pending because it was cancelled.")
    if invitation.status != InvitationStatus.PENDING:
        raise InvitationError("This invitation is no longer pending.")


def get_pending_invitations(trip):
    """Return PENDING invitations for a trip."""
    return trip.invitations.filter(status=InvitationStatus.PENDING).select_related("invitee")


def send_trip_invitations(trip, captain, invitee_ids: list, *, request_id=None) -> list:
    """Send invitations to a list of user IDs. Validates each and sends realtime notification.

    Every invitation in one batch shares the ``request_id``. A retry by the same
    captain with the same key and invitees returns that batch in its current state.
    """
    if not invitee_ids:
        raise InviteError("No invitee IDs provided.")

    invitees = list(User.objects.filter(pk__in=invitee_ids, is_profile_completed=True))
    if len(invitees) != len(invitee_ids):
        raise InviteError("One or more users not found.")

    created = []
    with transaction.atomic():
        try:
            locked_trip = Trip.objects.select_for_update().get(pk=trip.pk)
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        _assert_captain(locked_trip, captain)
        invitee_pks = {invitee.pk for invitee in invitees}
        batch = []
        if request_id is not None:
            batch = list(
                TripInvitation.objects
                .filter(trip=locked_trip, inviter=captain, request_id=request_id)
                .select_related("invitee")
                .order_by("created_at", "id")
            )
            if batch and {inv.invitee_id for inv in batch} == invitee_pks:
                return batch

        # An exact replay still returns its batch. Otherwise a deactivated
        # invitee gets the same response as an unknown ID, before any other
        # check. The row locks stop a concurrent deactivation from receiving a
        # new invitation. The captain is locked in the same pk order as the
        # friend request pair lock so the two paths cannot deadlock.
        user_states = dict(
            User.objects.select_for_update(no_key=True)
            .filter(pk__in=invitee_pks | {captain.pk})
            .order_by("pk")
            .values_list("pk", "is_active")
        )
        if not all(user_states.get(pk) for pk in invitee_pks):
            raise InviteError("One or more users not found.")

        if batch:
            raise RequestAlreadyProcessedError(
                "This request was already processed. Check the latest invitations."
            )
        if locked_trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            raise InviteError("Cannot invite members to a trip that is completed or cancelled.")

        friend_ids = _lock_invitee_friendships(captain, invitee_pks)
        pending_ids = set(
            locked_trip.invitations.filter(
                invitee_id__in=invitee_pks, status=InvitationStatus.PENDING,
            ).order_by().values_list("invitee_id", flat=True)
        )

        for invitee in invitees:
            if invitee == captain:
                raise InviteError("Cannot invite yourself.")

            if invitee.pk not in friend_ids:
                raise NotFriendError("Cannot invite this user.")

            # A membership added by an earlier write in this transaction
            # must still abort the batch before inviting that recipient.
            if locked_trip.memberships.filter(user=invitee, status=MemberStatus.ACTIVE).exists():
                raise AlreadyMemberError("Cannot invite this user.")

            if invitee.pk in pending_ids:
                raise AlreadyInvitedError("Cannot invite this user.")

            try:
                inv = TripInvitation.objects.create(
                    trip=locked_trip,
                    inviter=captain,
                    invitee=invitee,
                    status=InvitationStatus.PENDING,
                    request_id=request_id,
                )
            except IntegrityError as exc:
                raise AlreadyInvitedError("Cannot invite this user.") from exc
            created.append(inv)

            create_notification(
                recipient=invitee,
                notification_type=NotificationType.TRIP_INVITATION,
                actor=captain,
                payload={
                    "trip_id": str(locked_trip.id),
                    "trip_name": locked_trip.name,
                    "trip_timezone": locked_trip.timezone,
                    "destination": locked_trip.destination,
                    "start_date": str(locked_trip.start_date),
                    "end_date": str(locked_trip.end_date),
                    "invitation_id": str(inv.id),
                },
            )

    return created


def accept_invitation(invitation_id, actor) -> TripMember:
    """Accept a PENDING invitation. Creates ACTIVE TripMember for invitee."""
    with transaction.atomic():
        invitation_reference = (
            TripInvitation.objects.filter(pk=invitation_id, invitee=actor)
            .values("trip_id")
            .first()
        )
        if invitation_reference is None:
            raise TripNotFoundError("Invitation not found.")

        try:
            trip = Trip.objects.select_for_update().get(
                pk=invitation_reference["trip_id"]
            )
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        try:
            invitation = (
                TripInvitation.objects
                .select_related("inviter")
                .select_for_update(of=("self",))
                .get(pk=invitation_id, invitee=actor, trip=trip)
            )
        except TripInvitation.DoesNotExist:
            raise TripNotFoundError("Invitation not found.")

        _assert_invitation_pending(invitation)

        if trip.status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            raise InvitationError("This trip is no longer open to new members.")

        if TripMember.objects.filter(trip=trip, user=actor, status=MemberStatus.ACTIVE).exists():
            raise AlreadyActiveTripMemberError("You are already an active member of this trip.")

        invitation.status = InvitationStatus.ACCEPTED
        invitation.responded_at = timezone.now()
        invitation.save(update_fields=["status", "responded_at"])

        try:
            membership = TripMember.objects.create(
                trip=trip,
                user=actor,
                role=TripRole.MEMBER,
                status=MemberStatus.ACTIVE,
            )
        except IntegrityError as exc:
            raise AlreadyActiveTripMemberError(
                "You are already an active member of this trip."
            ) from exc

        invalidate_trip_tab(trip.id, "trip")
        invalidate_trip_tab(trip.id, "expenses")
        recipient = _response_recipient(trip, invitation, actor)
        if recipient is not None:
            create_notification(
                recipient=recipient,
                notification_type=NotificationType.TRIP_INVITATION_ACCEPTED,
                actor=actor,
                payload={
                    "trip_id": str(trip.id),
                    "trip_name": trip.name,
                    "trip_timezone": trip.timezone,
                    "accepted_by_name": actor.display_name,
                },
            )

    return membership


def decline_invitation(invitation_id, actor) -> TripInvitation:
    """Decline a PENDING invitation.

    Lock the trip before the invitation, like acceptance, so the response sees
    any departure or captaincy handoff that committed first.
    """
    with transaction.atomic():
        invitation_reference = (
            TripInvitation.objects.filter(pk=invitation_id, invitee=actor)
            .values("trip_id")
            .first()
        )
        if invitation_reference is None:
            raise TripNotFoundError("Invitation not found.")

        try:
            trip = Trip.objects.select_for_update().get(
                pk=invitation_reference["trip_id"]
            )
        except Trip.DoesNotExist:
            raise TripNotFoundError("Trip not found.")

        try:
            invitation = (
                TripInvitation.objects
                .select_related("inviter")
                .select_for_update(of=("self",))
                .get(pk=invitation_id, invitee=actor, trip=trip)
            )
        except TripInvitation.DoesNotExist:
            raise TripNotFoundError("Invitation not found.")

        _assert_invitation_pending(invitation)

        invitation.status = InvitationStatus.DECLINED
        invitation.responded_at = timezone.now()
        invitation.save(update_fields=["status", "responded_at"])

        recipient = _response_recipient(trip, invitation, actor)
        if recipient is not None:
            create_notification(
                recipient=recipient,
                notification_type=NotificationType.TRIP_INVITATION_DECLINED,
                actor=actor,
                payload={
                    "trip_id": str(trip.id),
                    "trip_name": trip.name,
                    "trip_timezone": trip.timezone,
                    "declined_by_name": actor.display_name,
                },
            )

    return invitation


def cancel_trip_invitation(trip_id, invitation_id, actor) -> TripInvitation:
    """Cancel a PENDING invitation. Only the current captain of an open trip may do this.

    The trip lock serializes cancellation with acceptance, invite-link joins and
    lifecycle changes, so an invitee can never join through a cancelled invitation.
    """
    with transaction.atomic():
        trip = _get_locked_trip(trip_id)
        _ensure_captain_can_mutate(trip, actor)

        try:
            invitation = (
                TripInvitation.objects
                .select_related("invitee")
                .select_for_update(of=("self",))
                .get(pk=invitation_id, trip=trip)
            )
        except TripInvitation.DoesNotExist:
            raise InvitationNotFoundError("Invitation not found.")

        if invitation.status != InvitationStatus.PENDING:
            raise InvitationError("This invitation is no longer pending.")

        invitation.status = InvitationStatus.CANCELLED
        invitation.save(update_fields=["status"])

    return invitation
