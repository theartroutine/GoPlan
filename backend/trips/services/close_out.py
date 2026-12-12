import hashlib
import json

from django.db import transaction
from django.db.models import Count, Max, Q

from checklists.models import Task
from expenses.models import ExpenseProposal
from trips.models import InvitationStatus, TimelineActivityStatus, TripStatus

from .access import _assert_captain, _get_locked_trip
from .errors import StatusTransitionError


class CloseOutChangedError(StatusTransitionError):
    error_code = "CLOSE_OUT_CHANGED"


def close_out_snapshot(trip, actor):
    """Read the reviewed facts while the caller holds the trip mutation lock."""
    # Expenses consumes the public trip services, so import only at call time.
    from expenses.services import build_expense_dashboard

    dashboard = build_expense_dashboard(trip_id=trip.pk, actor=actor)
    settlement = dashboard["settlement"]
    transfers = list(settlement.transfers.all()) if settlement else []
    proposals = list(trip.expense_proposals.filter(
        status=ExpenseProposal.Status.PENDING,
    ).order_by("id").values_list("id", flat=True))
    # An invitee can decline while holding just the invitation lock.
    invitations = list(trip.invitations.select_for_update().filter(
        status=InvitationStatus.PENDING,
    ).order_by("id").values_list("id", flat=True))
    tasks = list(Task.objects.filter(trip=trip, deleted=False).values_list("id", "version", "completed_at"))
    activities = trip.timeline_activities.exclude(status=TimelineActivityStatus.CANCELLED).aggregate(
        total=Count("pk"), done=Count("pk", filter=Q(status=TimelineActivityStatus.DONE)), latest=Max("updated_at"),
    )
    latest_activity = activities.pop("latest")
    review = {
        "currency_code": trip.currency_code,
        "expense_count": len(dashboard["expenses"]),
        "total_amount": dashboard["summary"]["total_amount"],
        "missing_amount": dashboard["summary"]["missing_amount"],
        "settlement_finalized": settlement is not None,
        "unsent": sum(row.payer_marked_sent_at is None for row in transfers),
        "awaiting_receipt": sum(
            row.payer_marked_sent_at is not None and row.recipient_confirmed_at is None for row in transfers
        ),
        "pending_proposals": len(proposals),
        "pending_invitations": len(invitations),
        "activities": activities,
        "tasks": {"total": len(tasks), "done": sum(completed is not None for _, _, completed in tasks)},
    }
    # Detect replacement even when the counts still match. This is a concurrency
    # check only. Membership, role, status and settlement are checked separately.
    facts = [trip.pk, trip.updated_at, settlement.pk if settlement else None, review,
             invitations, proposals, tasks, latest_activity]
    review["revision"] = hashlib.sha256(json.dumps(facts, sort_keys=True, default=str).encode()).hexdigest()
    return review


@transaction.atomic
def get_trip_close_out(trip_id, actor):
    trip = _get_locked_trip(trip_id)
    _assert_captain(trip, actor)
    if trip.status != TripStatus.ONGOING:
        raise StatusTransitionError("Only an ongoing trip can be reviewed for completion.")
    return close_out_snapshot(trip, actor)
