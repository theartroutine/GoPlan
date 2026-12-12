from uuid import UUID

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from expenses.models import ExpenseProposal
from expenses.services import (
    ExpenseServiceError,
    SettlementAlreadyFinalizedError,
    _active_settlement,
    _assert_trip_open_for_expenses,
    _get_member_trip,
    create_expense,
    normalize_currency_amount,
    set_contribution,
    split_amount_evenly,
)
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import TripPermissionError


class ProposalConflict(ExpenseServiceError):
    error_code = "PROPOSAL_CONFLICT"


class ProposalNotFound(ExpenseServiceError):
    error_code = "PROPOSAL_NOT_FOUND"


def list_proposals(*, trip_id, actor):
    trip, membership = _get_member_trip(trip_id, actor)
    rows = ExpenseProposal.objects.filter(trip=trip).select_related("proposer", "decided_by")
    if membership.role != TripRole.CAPTAIN:
        rows = rows.filter(proposer=actor)
    return rows.order_by(F("decided_at").desc(nulls_first=True), "-created_at")


def _assert_open(trip):
    _assert_trip_open_for_expenses(trip)
    if _active_settlement(trip):
        raise SettlementAlreadyFinalizedError("Proposals are locked during settlement.")


def _participants(trip, ids):
    return list(
        TripMember.objects.filter(trip=trip, status=MemberStatus.ACTIVE, user_id__in=ids)
        .select_related("user")
        .order_by("joined_at", "id")
    )


def _snapshot_ids(proposal):
    return [UUID(row["id"]) for row in proposal.participants]


@transaction.atomic
def submit_proposal(*, trip_id, actor, request_id, title, description, currency_code, total_amount, participant_ids):
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.MEMBER:
        raise TripPermissionError("Only members can propose their own expenses.")
    _assert_open(trip)
    if currency_code != trip.currency_code:
        raise ProposalConflict("The trip currency changed. Reload the trip and check the amount.")
    amount = normalize_currency_amount(total_amount, currency_code)
    ids = set(participant_ids)
    if actor.id not in ids or len(ids) != len(participant_ids):
        raise ExpenseServiceError("Include yourself and select each participant only once.")

    requests = ExpenseProposal.objects.filter(trip=trip, proposer=actor)
    matching = requests.filter(title=title, description=description, total_amount=amount, currency_code=currency_code)
    previous = requests.filter(request_id=request_id).first()
    if previous:
        if matching.filter(pk=previous.pk).exists() and set(_snapshot_ids(previous)) == ids:
            return previous
        raise ProposalConflict("This submission was already received. Refresh your proposals.")
    if any(set(_snapshot_ids(row)) == ids for row in matching.filter(status=ExpenseProposal.Status.PENDING)):
        raise ProposalConflict("An identical proposal is already pending. Refresh your proposals.")

    members = _participants(trip, ids)
    if len(members) != len(ids):
        raise ProposalConflict("A selected person is unavailable. Reload the trip and check participants.")
    shares = split_amount_evenly(amount, members, currency_code)
    participants = [
        {
            "id": str(member.user_id),
            "display_name": member.user.display_name,
            "identify_tag": member.user.identify_tag,
            "share_amount": format(share, "f"),
        }
        for member, share in zip(members, shares, strict=True)
    ]
    return ExpenseProposal.objects.create(
        trip=trip, proposer=actor, request_id=request_id, title=title, description=description,
        total_amount=amount, currency_code=currency_code, participants=participants,
    )


def _approve(trip, proposal, actor):
    ids = _snapshot_ids(proposal)
    members = _participants(trip, ids)
    if (
        trip.currency_code != proposal.currency_code
        or [member.user_id for member in members] != ids
        or not any(member.user_id == proposal.proposer_id and member.role == TripRole.MEMBER for member in members)
    ):
        raise ProposalConflict("Currency or membership changed. Reject this proposal and request a new one.")

    expense = create_expense(
        trip_id=trip.id, actor=actor, title=proposal.title, description=proposal.description,
        total_amount=proposal.total_amount, collector_id=proposal.proposer_id, participant_ids=ids,
    )
    set_contribution(
        trip_id=trip.id, expense_id=expense.id, actor=actor,
        target_user_id=proposal.proposer_id, amount=proposal.total_amount,
    )
    proposal.expense_id = expense.id


@transaction.atomic
def decide_proposal(*, trip_id, proposal_id, actor, decision):
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can review proposals.")
    _assert_open(trip)
    try:
        proposal = ExpenseProposal.objects.select_for_update().get(pk=proposal_id, trip=trip)
    except ExpenseProposal.DoesNotExist:
        raise ProposalNotFound("Proposal not found.")
    if proposal.status != ExpenseProposal.Status.PENDING:
        raise ProposalConflict("This proposal was already reviewed. Refresh proposals to see the decision.")
    if decision == ExpenseProposal.Status.APPROVED:
        _approve(trip, proposal, actor)
    elif decision != ExpenseProposal.Status.REJECTED:
        raise ExpenseServiceError("Select approve or reject.")
    proposal.status = decision
    proposal.decided_by = actor
    proposal.decided_at = timezone.now()
    proposal.save(update_fields=["status", "decided_by", "decided_at", "expense_id"])
    return proposal
