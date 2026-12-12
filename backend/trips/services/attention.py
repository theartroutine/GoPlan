from checklists.models import Task
from expenses.models import ExpenseProposal, SettlementStatus
from polls.models import Poll
from trips.models import TripRole, TripStatus

from .access import _get_visible_trip_membership


def get_trip_attention(trip_id, actor):
    """Only count actions the current membership can take on this trip."""
    trip, member = _get_visible_trip_membership(trip_id, actor)
    counts = {
        "role": member.role,
        "status": trip.status,
        "unvoted_polls": 0,
        "assigned_tasks": 0,
        "review_proposals": None,
    }
    if trip.status not in (TripStatus.PLANNING, TripStatus.ONGOING):
        return counts

    counts["unvoted_polls"] = Poll.objects.filter(trip=trip, closed=False).exclude(vote__user=actor).count()
    counts["assigned_tasks"] = Task.objects.filter(
        trip=trip, assignee=member, deleted=False, completed_at=None,
    ).count()
    if member.role == TripRole.CAPTAIN and not trip.settlements.filter(status=SettlementStatus.FINALIZED).exists():
        counts["review_proposals"] = trip.expense_proposals.filter(status=ExpenseProposal.Status.PENDING).count()
    return counts
