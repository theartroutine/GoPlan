from decimal import Decimal
from uuid import UUID

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from expenses.models import ExpenseProposal, SplitMode
from expenses.services import (
    ExpenseServiceError,
    SettlementAlreadyFinalizedError,
    _active_settlement,
    _assert_trip_open_for_expenses,
    _get_member_trip,
    _selected_members,
    create_expense,
    normalize_currency_amount,
    set_contribution,
    split_expense_amount,
)
from trips.models import TripRole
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


def _snapshot_ids(proposal):
    return [UUID(row["id"]) for row in proposal.participants]


def _snapshot_values(proposal):
    if proposal.split_mode == SplitMode.EQUAL:
        return None
    field = "percentage" if proposal.split_mode == SplitMode.PERCENTAGE else "share_amount"
    return {UUID(row["id"]): Decimal(row[field]) for row in proposal.participants}


@transaction.atomic
def submit_proposal(
    *, trip_id, actor, request_id, title, description, currency_code, total_amount, participant_ids,
    split_mode=SplitMode.EQUAL, split_values=None, check_participant_order=False, participant_membership_ids=None,
):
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
        if (
            matching.filter(pk=previous.pk).exists() and set(_snapshot_ids(previous)) == ids
            and (participant_membership_ids is None or (
                _snapshot_ids(previous) == participant_ids
                and [row.get("membership_id") for row in previous.participants] == list(map(str, participant_membership_ids))
            ))
            and previous.split_mode == split_mode and _snapshot_values(previous) == split_values
        ):
            return previous
        raise ProposalConflict("This submission was already received. Refresh your proposals.")
    if any(set(_snapshot_ids(row)) == ids for row in matching.filter(status=ExpenseProposal.Status.PENDING)):
        raise ProposalConflict("A similar proposal is already pending. Refresh your proposals.")

    try:
        members = _selected_members(
            trip, participant_ids, check_participant_order=check_participant_order,
            participant_membership_ids=participant_membership_ids,
        )
    except ExpenseServiceError as exc:
        raise ProposalConflict("A selected person is unavailable. Reload the trip and check participants.") from exc
    shares = split_expense_amount(amount, currency_code, [member.user_id for member in members], split_mode, split_values)
    participants = [
        {
            "id": str(member.user_id),
            "membership_id": str(member.pk),
            "display_name": member.user.display_name,
            "identify_tag": member.user.identify_tag,
            "share_amount": format(share, "f"),
            **({"percentage": format(split_values[member.user_id], "f")} if split_mode == SplitMode.PERCENTAGE else {}),
        }
        for member, share in zip(members, shares, strict=True)
    ]
    return ExpenseProposal.objects.create(
        trip=trip, proposer=actor, request_id=request_id, title=title, description=description,
        total_amount=amount, currency_code=currency_code, participants=participants, split_mode=split_mode,
    )


def _approve(trip, proposal, actor):
    ids = _snapshot_ids(proposal)
    stale = "Currency or membership changed. Reject this proposal and request a new one."
    try:
        members = _selected_members(trip, ids)
    except ExpenseServiceError as exc:
        raise ProposalConflict(stale) from exc
    if (
        trip.currency_code != proposal.currency_code
        or [member.user_id for member in members] != ids
        or any(row.get("membership_id", str(member.pk)) != str(member.pk)
               for row, member in zip(proposal.participants, members, strict=True))
        or not any(member.user_id == proposal.proposer_id and member.role == TripRole.MEMBER for member in members)
    ):
        raise ProposalConflict(stale)

    expense = create_expense(
        trip_id=trip.id, actor=actor, title=proposal.title, description=proposal.description,
        total_amount=proposal.total_amount, collector_id=proposal.proposer_id, participant_ids=ids,
        split_mode=proposal.split_mode, split_values=_snapshot_values(proposal),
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
