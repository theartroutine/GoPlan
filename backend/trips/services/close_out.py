import hashlib
import json

from django.db import transaction
from django.db.models import Count, Max, Q

from checklists.models import Task
from expenses.models import ExpenseProposal, SettlementStatus
from trips.models import InvitationStatus, TimelineActivityStatus, TripRole, TripStatus

from .access import _get_active_trip_membership_for_share
from .errors import StatusTransitionError, TripPermissionError


class CloseOutChangedError(StatusTransitionError):
    error_code = "CLOSE_OUT_CHANGED"


def close_out_snapshot(trip, *, lock_invitations=True):
    """Read the reviewed facts while the caller holds a trip lock and has checked the captain.

    Completion holds the mutation lock and locks invitations. The preview only
    needs a consistent read, because completion recomputes the revision.
    """
    # Expenses consumes the public trip services, so import only at call time.
    from expenses.services import expense_bill_totals

    bills = expense_bill_totals(trip)
    settlement = trip.settlements.filter(status=SettlementStatus.FINALIZED).first()
    transfers = list(settlement.transfers.all()) if settlement else []
    proposals = list(trip.expense_proposals.filter(
        status=ExpenseProposal.Status.PENDING,
    ).order_by("id").values_list("id", flat=True))
    # Completion locks the pending invitations it reviews. Acceptance and decline
    # take the trip lock first, so they wait for this revision check.
    invitation_rows = trip.invitations.select_for_update() if lock_invitations else trip.invitations.all()
    invitations = list(invitation_rows.filter(
        status=InvitationStatus.PENDING,
    ).order_by("id").values_list("id", flat=True))
    tasks = list(Task.objects.filter(trip=trip, deleted=False).values_list("id", "version", "completed_at"))
    activities = trip.timeline_activities.exclude(status=TimelineActivityStatus.CANCELLED).aggregate(
        total=Count("pk"), done=Count("pk", filter=Q(status=TimelineActivityStatus.DONE)), latest=Max("updated_at"),
    )
    latest_activity = activities.pop("latest")
    review = {
        "currency_code": trip.currency_code,
        "expense_count": bills["expense_count"],
        "total_amount": bills["summary"]["total_amount"],
        "missing_amount": bills["summary"]["missing_amount"],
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
    # A preview is a read. Check access before any row lock and share the trip
    # lock with other readers. complete_trip keeps the exclusive locks.
    trip, membership = _get_active_trip_membership_for_share(trip_id, actor)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")
    if trip.status != TripStatus.ONGOING:
        raise StatusTransitionError("Only an ongoing trip can be reviewed for completion.")
    return close_out_snapshot(trip, lock_invitations=False)
