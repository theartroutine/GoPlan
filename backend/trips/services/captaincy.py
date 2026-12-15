import asyncio

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction

from trips.models import MemberStatus, TripMember, TripRole, TripStatus

from .access import _assert_not_terminal, _get_active_trip_membership_for_update
from .errors import NotTripCaptainError, TripServiceError


class CaptaincyChangedError(TripServiceError):
    error_code = "CAPTAINCY_CHANGED"


async def _notify_members(trip_id, user_ids):
    # Existing session-checked sockets only carry a hint. Never grant a role via WS.
    layer = get_channel_layer()
    event = {"type": "notification_push", "data": {"type": "trip.captain_changed", "trip_id": str(trip_id)}}
    await asyncio.gather(*(layer.group_send(f"notifications_{user_id}", event) for user_id in user_ids))


def get_captaincies_blocking_user_deletion(user_ids):
    """Return the active captain memberships that must be handed off before deleting these users.

    Deleting a user cascades to their memberships, so an active captain of a
    live (PLANNING or ONGOING) trip would leave that trip without a captain.
    Terminal trips are excluded because captaincy can no longer be transferred
    there, so including them would make the user impossible to delete.
    """
    return list(
        TripMember.objects.filter(
            user_id__in=user_ids,
            status=MemberStatus.ACTIVE,
            role=TripRole.CAPTAIN,
            trip__status__in=(TripStatus.PLANNING, TripStatus.ONGOING),
        )
        .select_related("trip", "user")
        .order_by("user__email", "trip__name", "trip_id")
    )


@transaction.atomic
def transfer_captaincy(trip_id, actor, *, captain_membership_id, target_membership_id, trip_updated_at):
    trip, captain = _get_active_trip_membership_for_update(trip_id, actor)
    if captain.role != TripRole.CAPTAIN:
        raise NotTripCaptainError("Only the current captain can transfer captaincy.")
    _assert_not_terminal(trip)
    if captain.pk != captain_membership_id or trip.updated_at != trip_updated_at:
        raise CaptaincyChangedError("The trip changed. Review the members again.")

    active = trip.memberships.filter(status=MemberStatus.ACTIVE)
    target = active.select_related("user").select_for_update(of=("self",)).filter(pk=target_membership_id).first()
    if target is None or not target.eligible_for_captaincy:
        raise CaptaincyChangedError("Choose another active member of this trip.")

    captain.role = TripRole.MEMBER
    captain.save(update_fields=["role"])
    target.role = TripRole.CAPTAIN
    target.save(update_fields=["role"])
    trip.save(update_fields=["updated_at"])

    user_ids = list(active.values_list("user_id", flat=True))
    transaction.on_commit(lambda: async_to_sync(_notify_members)(trip.pk, user_ids), robust=True)
    return target
