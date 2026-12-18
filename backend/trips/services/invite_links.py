from datetime import timedelta
from uuid import uuid4

from django.core.signing import BadSignature, Signer
from django.db import transaction
from django.utils import timezone

from notifications.models import NotificationType
from notifications.services import create_notification
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import (
    InvitationStatus, MemberStatus, TripInviteLink, TripMember, TripRole, TripStatus,
)

from .access import _assert_captain, _assert_not_terminal, _get_locked_trip
from .errors import InvitationError, TripNotFoundError

LINK_LIFETIME = timedelta(days=7)
signer = Signer(salt="trips.invite-link")


class LinkUnavailable(InvitationError):
    error_code = "INVITE_LINK_UNAVAILABLE"


class LinkChanged(InvitationError):
    error_code = "INVITE_LINK_CHANGED"


@transaction.atomic
def manage_invite_link(trip_id, actor, *, action=None, version=None):
    trip = _get_locked_trip(trip_id)
    _assert_captain(trip, actor)
    _assert_not_terminal(trip)
    link = TripInviteLink.objects.filter(trip=trip).first()
    now = timezone.now()
    if action and version != (link.version if link else None):
        raise LinkChanged("The invitation changed. Reload before making changes.")
    if action == "replace":
        link, _ = TripInviteLink.objects.update_or_create(
            trip=trip, defaults={
                "version": uuid4(), "issued_at": now, "expires_at": now + LINK_LIFETIME,
                "revoked_at": None,
            },
        )
    if not link:
        return {"status": "none", "version": None}
    if action == "revoke":
        link.revoked_at = now
        link.save(update_fields=["revoked_at"])
    result = {"version": str(link.version), "expires_at": link.expires_at}
    if link.revoked_at:
        return {**result, "status": "revoked"}
    if link.expires_at <= now:
        return {**result, "status": "expired"}
    return {**result, "status": "active", "credential": signer.sign(link.version.hex)}


@transaction.atomic
def use_invite_link(actor, *, credential, action, user_id):
    # A BFF refresh can pick up another tab's account between preview and confirmation.
    if action not in ("preview", "accept") or user_id != actor.pk:
        raise LinkUnavailable()
    try:
        version = signer.unsign(credential)
    except BadSignature:
        raise LinkUnavailable() from None

    trip_id = TripInviteLink.objects.filter(version=version).values_list("trip_id", flat=True).first()
    if not trip_id:
        raise LinkUnavailable()
    # Serialize with replacement, revocation, direct invites and membership/lifecycle changes.
    try:
        trip = _get_locked_trip(trip_id)
    except TripNotFoundError:
        raise LinkUnavailable() from None
    if trip.status not in (TripStatus.PLANNING, TripStatus.ONGOING):
        raise LinkUnavailable()
    link = TripInviteLink.objects.filter(trip=trip, version=version, revoked_at=None).first()
    now = timezone.now()
    if not link or link.expires_at <= now:
        raise LinkUnavailable()

    latest = trip.memberships.filter(user=actor).order_by("-joined_at").first()
    active = latest is not None and latest.status == MemberStatus.ACTIVE
    if latest and not active and (not latest.left_at or latest.left_at >= link.issued_at):
        raise LinkUnavailable()
    if action == "preview":
        return {
            "name": trip.name, "expires_at": link.expires_at,
            "member_trip_id": str(trip.pk) if active else None,
        }

    if not active:
        trip.invitations.filter(invitee=actor, status=InvitationStatus.PENDING).update(
            status=InvitationStatus.ACCEPTED, responded_at=now,
        )
        TripMember.objects.create(trip=trip, user=actor, role=TripRole.MEMBER)
        invalidate_trip_tab(trip.id, "trip")
        if latest:
            invalidate_trip_tab(trip.id, "expenses")
        create_notification(
            recipient=trip.memberships.select_related("user").get(
                role=TripRole.CAPTAIN, status=MemberStatus.ACTIVE,
            ).user,
            notification_type=NotificationType.TRIP_INVITATION_ACCEPTED,
            actor=actor, payload={
                "trip_id": str(trip.pk), "trip_name": trip.name,
                "trip_timezone": trip.timezone,
                "accepted_by_name": actor.display_name,
            },
        )
    return {"trip_id": str(trip.pk)}
