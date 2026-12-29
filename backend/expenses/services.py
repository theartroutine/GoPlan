from __future__ import annotations

import hashlib
import json
from collections import defaultdict, deque
from collections.abc import Iterator, Sequence, Sized
from datetime import timedelta
from decimal import ROUND_DOWN, Decimal, InvalidOperation
from heapq import nsmallest
from uuid import UUID

from django.db import IntegrityError, transaction
from django.db.models import (
    CharField,
    Count,
    DecimalField,
    F,
    Max,
    OuterRef,
    Prefetch,
    Q,
    Subquery,
    Sum,
    Value,
    Window,
)
from django.db.models.functions import Coalesce, Concat
from django.utils import timezone

from expenses.models import (
    Expense,
    ExpenseContribution,
    ExpenseLedgerEntry,
    ExpenseLedgerEventType,
    ExpenseParticipant,
    SettlementStatus,
    SettlementTransfer,
    SplitMode,
    TripSettlement,
)
from realtime.trip_tabs import invalidate_trip_tab
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus
from trips.services import (
    NotTripMemberError,
    TripNotFoundError,
    TripPermissionError,
    TripTerminalError,
)
from trips.services.access import _get_active_trip_membership_for_share


ZERO_DECIMAL_CURRENCIES = {"VND", "JPY", "KRW"}
EXPENSE_AMOUNT_MAX_DIGITS = 14
EXPENSE_AMOUNT_DECIMAL_PLACES = 2
EXPENSE_AMOUNT_MAX_WHOLE_DIGITS = (
    EXPENSE_AMOUNT_MAX_DIGITS - EXPENSE_AMOUNT_DECIMAL_PLACES
)
EXPENSE_AMOUNT_MAX_VALUE = Decimal("999999999999.99")
MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS = 16


class ExpenseServiceError(Exception):
    error_code: str = "EXPENSE_ERROR"


class ExpenseLockedError(ExpenseServiceError):
    error_code = "EXPENSE_LOCKED"


class ExpenseNotFoundError(ExpenseServiceError):
    error_code = "EXPENSE_NOT_FOUND"


class ContributionUserNotParticipantError(ExpenseServiceError):
    error_code = "CONTRIBUTION_USER_NOT_PARTICIPANT"


class CollectorNotParticipantError(ExpenseServiceError):
    error_code = "COLLECTOR_NOT_PARTICIPANT"


class ParticipantConflictError(ExpenseServiceError):
    error_code = "PARTICIPANT_CONFLICT"


class SettlementAlreadyFinalizedError(ExpenseServiceError):
    error_code = "SETTLEMENT_ALREADY_FINALIZED"


class SettlementNotFinalizedError(ExpenseServiceError):
    error_code = "SETTLEMENT_NOT_FINALIZED"


class SettlementTransferActivityError(ExpenseServiceError):
    error_code = "SETTLEMENT_TRANSFER_ACTIVITY"


class SettlementUnderfundedError(ExpenseServiceError):
    error_code = "SETTLEMENT_UNDERFUNDED"


class SettlementEmptyError(ExpenseServiceError):
    error_code = "SETTLEMENT_EMPTY"


class SettlementTransferTooLargeError(ExpenseServiceError):
    error_code = "SETTLEMENT_TRANSFER_TOO_LARGE"


class TransferNotFoundError(ExpenseServiceError):
    error_code = "TRANSFER_NOT_FOUND"


class NotTransferPayerError(ExpenseServiceError):
    error_code = "NOT_TRANSFER_PAYER"


class NotTransferRecipientError(ExpenseServiceError):
    error_code = "NOT_TRANSFER_RECIPIENT"


class TransferNotSentError(ExpenseServiceError):
    error_code = "TRANSFER_NOT_SENT"


def _assert_captain(trip: Trip, actor) -> None:
    if not TripMember.objects.filter(
        trip=trip,
        user=actor,
        role=TripRole.CAPTAIN,
        status=MemberStatus.ACTIVE,
    ).exists():
        raise TripPermissionError("Only the trip captain can perform this action.")


def _assert_trip_open_for_expenses(trip: Trip) -> None:
    if trip.status in {TripStatus.CANCELLED, TripStatus.COMPLETED}:
        raise TripTerminalError("Completed or cancelled trips cannot change expenses.")


def _get_member_trip(trip_id, actor, *, for_update: bool = False) -> tuple[Trip, TripMember]:
    if for_update:
        # Keep the global mutation lock order aligned with chat/AI and trip
        # membership services: Trip -> TripMember -> domain rows.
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

    membership_queryset = TripMember.objects.select_related("trip").filter(
        trip_id=trip_id,
        user=actor,
        status=MemberStatus.ACTIVE,
    )
    try:
        membership = membership_queryset.get()
    except TripMember.DoesNotExist:
        raise TripNotFoundError("Trip not found.")

    return membership.trip, membership


def _get_trip(trip_id, *, for_update: bool = False) -> Trip:
    try:
        trip_queryset = Trip.objects
        if for_update:
            trip_queryset = trip_queryset.select_for_update()
        return trip_queryset.get(pk=trip_id)
    except Trip.DoesNotExist:
        raise TripNotFoundError("Trip not found.")


def _assert_active_member_or_transfer_party(
    *,
    trip: Trip,
    transfer: SettlementTransfer,
    actor,
) -> None:
    if actor.id in {transfer.payer_id, transfer.recipient_id}:
        return

    if TripMember.objects.filter(
        trip=trip,
        user=actor,
        status=MemberStatus.ACTIVE,
    ).exists():
        return

    raise NotTripMemberError("You are not an active member of this trip.")


def _get_expense_for_update(trip: Trip, expense_id) -> Expense:
    try:
        return Expense.objects.select_for_update().get(pk=expense_id, trip=trip)
    except Expense.DoesNotExist:
        raise ExpenseNotFoundError("Expense not found.")


def _assert_expense_unlocked(expense: Expense) -> None:
    if expense.locked_at is not None:
        raise ExpenseLockedError("Locked expenses cannot be changed.")


def _get_active_member_user(trip: Trip, user_id):
    try:
        return TripMember.objects.select_related("user").get(
            trip=trip,
            user_id=user_id,
            status=MemberStatus.ACTIVE,
        ).user
    except TripMember.DoesNotExist:
        raise ExpenseServiceError("Collector must be an active trip member.")


def _with_transfer_parties(settlements):
    return settlements.prefetch_related(
        Prefetch("transfers", queryset=SettlementTransfer.objects.select_related("payer", "recipient")),
    )


def _active_settlement(
    trip: Trip,
    *,
    for_update: bool = False,
    prefetch_transfers: bool = False,
) -> TripSettlement | None:
    queryset = TripSettlement.objects.filter(trip=trip, status=SettlementStatus.FINALIZED)
    if for_update:
        queryset = queryset.select_for_update()
    if prefetch_transfers:
        queryset = _with_transfer_parties(queryset)
    settlement = queryset.order_by("-created_at").first()
    if settlement is not None:
        settlement.trip = trip
    return settlement


def _saved_settlement(trip: Trip, settlement_id) -> TripSettlement:
    settlement = _with_transfer_parties(TripSettlement.objects).get(pk=settlement_id)
    settlement.trip = trip
    return settlement


_PAYMENT_ORDERING = ("-created_at", "-id")


def list_my_payments(*, actor):
    # Payment obligations survive membership changes, including before finalization.
    return SettlementTransfer.objects.filter(
        Q(payer=actor) | Q(recipient=actor),
        settlement__status=SettlementStatus.FINALIZED,
    ).order_by(*_PAYMENT_ORDERING)


def my_payment_page(payments, *, count: int, offset: int, limit: int):
    page = payments[offset:offset + limit]
    if count > limit:
        # Sort just the authorized transfer IDs before joining both profiles and the trip.
        # Keep the slice in SQL so a reopened settlement cannot slip in between reads.
        page = SettlementTransfer.objects.filter(pk__in=page.values("pk")).order_by(*_PAYMENT_ORDERING)

    return page.select_related("payer", "recipient", "settlement__trip").only(
        "amount", "payer_marked_sent_at", "recipient_confirmed_at",
        "payer__display_name", "payer__identify_name", "payer__identify_code",
        "recipient__display_name", "recipient__identify_name", "recipient__identify_code",
        "settlement__trip__name", "settlement__trip__currency_code",
    )


def _get_active_transfer(trip: Trip, transfer_id) -> SettlementTransfer:
    try:
        transfer = (
            SettlementTransfer.objects.select_related(
                "payer",
                "recipient",
                "settlement",
            )
            .select_for_update()
            .get(
                pk=transfer_id,
                settlement__trip=trip,
                settlement__status=SettlementStatus.FINALIZED,
            )
        )
    except SettlementTransfer.DoesNotExist:
        raise TransferNotFoundError("Transfer not found.")
    transfer.settlement.trip = trip
    return transfer


def _get_transfer_action_context(trip_id, transfer_id, actor) -> tuple[Trip, SettlementTransfer]:
    try:
        trip, _membership = _get_member_trip(trip_id, actor, for_update=True)
    except TripNotFoundError:
        is_transfer_party = (
            SettlementTransfer.objects.filter(
                pk=transfer_id,
                settlement__trip_id=trip_id,
                settlement__status=SettlementStatus.FINALIZED,
            )
            .filter(Q(payer=actor) | Q(recipient=actor))
            .exists()
        )
        if not is_transfer_party:
            raise TripNotFoundError("Trip not found.")
        trip = _get_trip(trip_id, for_update=True)

    transfer = _get_active_transfer(trip, transfer_id)
    _assert_active_member_or_transfer_party(trip=trip, transfer=transfer, actor=actor)
    return trip, transfer


def _refresh_transfer_ai_action_drafts(*, trip_id, transfer_id) -> None:
    from ai.agent.draft_notifications import refresh_transfer_action_draft_messages

    refresh_transfer_action_draft_messages(
        trip_id=trip_id,
        transfer_id=transfer_id,
    )


def currency_minor_unit_factor(currency_code: str) -> int:
    normalized_code = currency_code.upper()
    if normalized_code in ZERO_DECIMAL_CURRENCIES:
        return 1
    return 100


def currency_amount_quantum(currency_code: str) -> Decimal:
    normalized_code = currency_code.upper()
    if normalized_code in ZERO_DECIMAL_CURRENCIES:
        return Decimal("1")
    return Decimal("0.01")


def normalize_currency_amount(amount: Decimal, currency_code: str) -> Decimal:
    quantum = currency_amount_quantum(currency_code)
    try:
        normalized_amount = amount.quantize(quantum)
    except InvalidOperation as exc:
        raise ExpenseServiceError("Invalid amount for this currency.") from exc

    if amount != normalized_amount:
        raise ExpenseServiceError("Amount has too many decimal places for this currency.")

    if normalized_amount <= 0:
        raise ExpenseServiceError("Amount must be greater than zero.")

    if normalized_amount > EXPENSE_AMOUNT_MAX_VALUE:
        raise ExpenseServiceError(
            "Amount must have no more than "
            f"{EXPENSE_AMOUNT_MAX_WHOLE_DIGITS} digits before the decimal point."
        )

    return normalized_amount


def normalize_non_negative_currency_amount(amount: Decimal, currency_code: str) -> Decimal:
    quantum = currency_amount_quantum(currency_code)
    try:
        normalized_amount = amount.quantize(quantum)
    except InvalidOperation as exc:
        raise ExpenseServiceError("Invalid amount for this currency.") from exc

    if amount != normalized_amount:
        raise ExpenseServiceError("Amount has too many decimal places for this currency.")

    if normalized_amount < 0:
        raise ExpenseServiceError("Amount must be greater than or equal to zero.")

    if normalized_amount > EXPENSE_AMOUNT_MAX_VALUE:
        raise ExpenseServiceError(
            "Amount must have no more than "
            f"{EXPENSE_AMOUNT_MAX_WHOLE_DIGITS} digits before the decimal point."
        )

    return normalized_amount


def amount_to_minor_units(amount: Decimal, currency_code: str) -> int:
    amount = normalize_currency_amount(amount, currency_code)
    factor = currency_minor_unit_factor(currency_code)
    return int(amount * factor)


def minor_units_to_amount(amount: int, currency_code: str) -> Decimal:
    factor = currency_minor_unit_factor(currency_code)
    return (Decimal(amount) / Decimal(factor)).quantize(currency_amount_quantum(currency_code))


def split_amount_evenly(
    total: Decimal,
    participants: int | Sized,
    currency_code: str = "VND",
) -> list[Decimal]:
    participant_count = participants if isinstance(participants, int) else len(participants)
    if participant_count <= 0:
        raise ExpenseServiceError("At least one participant is required.")

    normalized_total = normalize_currency_amount(total, currency_code)
    total_minor_units = amount_to_minor_units(normalized_total, currency_code)
    base_share, remainder = divmod(total_minor_units, participant_count)

    return [
        minor_units_to_amount(base_share + (1 if index < remainder else 0), currency_code)
        for index in range(participant_count)
    ]


def split_expense_amount(
    total: Decimal,
    currency: str,
    ids: Sequence[UUID],
    mode: str,
    values: dict[UUID, Decimal] | None,
) -> list[Decimal]:
    if mode == SplitMode.EQUAL:
        if values is not None:
            raise ExpenseServiceError("An equal split does not take custom shares.")
        return split_amount_evenly(total, len(ids), currency)
    if not values or values.keys() != set(ids):
        raise ExpenseServiceError("Enter one share for each selected participant.")
    ordered = [values[uid] for uid in ids]
    if mode == SplitMode.AMOUNT:
        amounts = [normalize_non_negative_currency_amount(value, currency) for value in ordered]
        if sum(amounts) != total:
            raise ExpenseServiceError("The shares must add up to the expense total.")
        return amounts
    if mode != SplitMode.PERCENTAGE:
        raise ExpenseServiceError("Choose a valid split method.")
    if any(not value.is_finite() or not 0 <= value <= 100 or value != value.quantize(Decimal("0.01"))
           for value in ordered) or sum(ordered) != 100:
        raise ExpenseServiceError("Use percentages with up to two decimal places that add up to 100%.")

    # Rank the fractional minor units, preserving snapshot order on ties.
    units = amount_to_minor_units(total, currency)
    parts = [divmod(units * int(value * 100), 10000) for value in ordered]
    shares = [whole for whole, _ in parts]
    ranked = sorted(range(len(parts)), key=lambda i: -parts[i][1])
    for index in ranked[:units - sum(shares)]:
        shares[index] += 1
    return [minor_units_to_amount(share, currency) for share in shares]


def _first_group_candidates(items: Sequence[tuple[object, Decimal]]) -> Iterator[tuple[int, ...]]:
    """Find proper zero-sum groups containing the lowest ID."""

    def subsets(start: int, end: int) -> list[tuple[Decimal, tuple[int, ...]]]:
        groups: list[tuple[Decimal, tuple[int, ...]]] = [(Decimal("0"), ())]
        for i in range(start, end):
            groups += [(total + items[i][1], group + (i,)) for total, group in groups]
        return groups

    # Keep index 0 in every group. Match complementary sums across the
    # remaining halves, retaining all ID choices for repeated amounts.
    middle = len(items) // 2
    right: dict[Decimal, list[tuple[int, ...]]] = defaultdict(list)
    for total, group in subsets(middle, len(items)):
        right[total].append(group)
    for total, group in subsets(1, middle):
        for other in right.get(-(items[0][1] + total), ()):
            if 1 + len(group) + len(other) < len(items):
                yield (0,) + group + other


def _max_zero_sum_partition(
    items: Sequence[tuple[object, Decimal]],
    creditors: int,
) -> tuple[tuple[int, ...], ...]:
    """Partition nonzero balances sorted by user ID, breaking ties by group IDs."""
    # Every group needs both signs. With only two of either sign, the
    # smallest first tuple fixes the optimal split. Keep only that candidate.
    matches = _first_group_candidates(items)
    max_groups = min(creditors, len(items) - creditors)
    candidates = nsmallest(1, matches) if max_groups == 2 else list(matches)
    if not candidates:
        return (tuple(range(len(items))),)
    if len(candidates) == 1:
        first_group = candidates[0]
        return first_group, tuple(i for i in range(len(items)) if i not in first_group)

    def indices(mask: int) -> tuple[int, ...]:
        return tuple(i for i in range(len(items)) if mask & (1 << i))

    # Every proper zero-sum subset either contains the lowest ID or is
    # the complement of one that does. Seed one completed group for each.
    full = (1 << len(items)) - 1
    counts = [0] * (full + 1)
    counts[full] = 1
    balanced = []
    for candidate in candidates:
        mask = sum(1 << i for i in candidate)
        balanced.extend((mask, full ^ mask))
        counts[mask] = counts[full ^ mask] = 1

    # Each return to zero in an ordering closes a group. Conversely, any
    # partition can be ordered group by group. Try each possible last item
    # per subset, counting only completed groups, in O(n * 2**n) time.
    for mask in range(1, full + 1):
        bits = mask
        best = 0
        while bits:
            bit = bits & -bits
            previous = counts[mask ^ bit]
            if previous > best:
                best = previous
            bits ^= bit
        counts[mask] += best

    # The first group contains the lowest remaining ID. Choose its smallest
    # index tuple that leaves enough groups, then apply the same tie-break
    # to the remainder.
    groups = []
    mask = full
    while mask:
        first = mask & -mask
        chosen = min(
            (
                group
                for group in balanced
                if group & first
                and group & mask == group
                and counts[mask ^ group] == counts[mask] - 1
            ),
            key=indices,
        )
        groups.append(indices(chosen))
        mask ^= chosen
    return tuple(groups)


def _opposite_pairs(items: Sequence[tuple[object, Decimal]]) -> list[tuple[int, int]]:
    # Only a complete pairing guarantees both the minimum and the old tie-break.
    # Match the earliest available ID first for each repeated amount.
    waiting: dict[Decimal, deque[int]] = defaultdict(deque)
    pairs = []
    for index, (_, balance) in enumerate(items):
        if waiting[-balance]:
            pairs.append((waiting[-balance].popleft(), index))
        else:
            waiting[balance].append(index)
    return sorted(pairs) if len(pairs) * 2 == len(items) else []


def _build_group_transfers(group_items: Sequence[tuple[object, Decimal]]) -> list[dict[str, object]]:
    debtors = [(user_key, -balance) for user_key, balance in group_items if balance < 0]
    creditors = [(user_key, balance) for user_key, balance in group_items if balance > 0]

    transfers: list[dict[str, object]] = []
    debtor_index = 0
    creditor_index = 0

    while debtor_index < len(debtors) and creditor_index < len(creditors):
        debtor_key, debt_amount = debtors[debtor_index]
        creditor_key, credit_amount = creditors[creditor_index]
        transfer_amount = min(debt_amount, credit_amount)

        transfers.append(
            {
                "payer": debtor_key,
                "recipient": creditor_key,
                "amount": transfer_amount,
            }
        )

        debt_amount -= transfer_amount
        credit_amount -= transfer_amount

        if debt_amount == 0:
            debtor_index += 1
        else:
            debtors[debtor_index] = (debtor_key, debt_amount)

        if credit_amount == 0:
            creditor_index += 1
        else:
            creditors[creditor_index] = (creditor_key, credit_amount)

    return transfers


def build_settlement_transfers(balances: dict[str, Decimal]) -> list[dict[str, object]]:
    """Minimize transfers for up to 16 nonzero balances keyed by user ID.

    Larger groups use exact pairs if all pairs fit the transfer field. The
    greedy fallback conserves balances but may use more than the minimum.
    """
    if sum(balances.values(), Decimal("0")) != 0:
        raise ExpenseServiceError("Settlement balances must net to zero.")

    items = sorted(
        ((user_key, balance) for user_key, balance in balances.items() if balance != 0),
        key=lambda item: str(item[0]),
    )
    if not items:
        return []
    # With a single payer or recipient every other person needs one transfer.
    creditors = sum(balance > 0 for _, balance in items)
    if creditors == 1 or creditors == len(items) - 1:
        return _build_group_transfers(items)

    groups: Sequence[tuple[int, ...]] = _opposite_pairs(items)
    if len(items) > MAX_OPTIMAL_SETTLEMENT_PARTICIPANTS:
        # Balances aggregated across expenses can exceed a single transfer's
        # precision. Preserve the existing greedy split in that case.
        if not groups or any(abs(balance) > EXPENSE_AMOUNT_MAX_VALUE for _, balance in items):
            return _build_group_transfers(items)
    elif not groups:
        groups = _max_zero_sum_partition(items, creditors)

    transfers: list[dict[str, object]] = []
    for group in groups:
        group_items = [items[index] for index in group]
        transfers.extend(_build_group_transfers(group_items))

    return transfers


def _save_expense_change(expense: Expense, changed_fields: Sequence[str] = ()) -> None:
    # Split editors and AI drafts share this version. Keep it increasing under
    # the expense lock even when auto_now repeats or the clock moves back.
    previous = expense.updated_at
    expense.save(update_fields=[*changed_fields, "updated_at"])
    if expense.updated_at <= previous:
        expense.updated_at = previous + timedelta(microseconds=1)
        Expense.objects.filter(pk=expense.pk).update(updated_at=expense.updated_at)


def _assert_expense_version(expense: Expense, expected_updated_at) -> None:
    # Callers pass the version they last read. Check it under the expense lock
    # so a stale editor cannot overwrite or delete amounts saved after that read.
    if expected_updated_at is not None and expected_updated_at != expense.updated_at:
        raise ParticipantConflictError("This expense changed. Reload it and check the amounts.")


def _lock_contribution_expense(trip_id, expense_id, actor) -> tuple[Trip, Expense]:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")
    _assert_trip_open_for_expenses(trip)

    expense = _get_expense_for_update(trip, expense_id)
    _assert_expense_unlocked(expense)
    return trip, expense


@transaction.atomic
def mark_all_participants_paid(*, trip_id, expense_id, actor) -> list[ExpenseContribution]:
    trip, expense = _lock_contribution_expense(trip_id, expense_id, actor)
    # Use the saved order and shares, including zero shares and former members.
    shares = expense.participants.values_list("user_id", "share_amount")
    existing = {row.user_id: row for row in expense.contributions.select_for_update()}
    contributions = []
    events = []
    changed = False
    for user_id, share in shares:
        amount = normalize_non_negative_currency_amount(share, expense.currency_code)
        row = existing.get(user_id)
        if row is None:
            row = ExpenseContribution(expense=expense, user_id=user_id, amount=Decimal("0"))
        if row.amount != amount:
            changed = True
        row.amount = amount
        row.updated_by = actor
        contributions.append(row)
        events.append(ExpenseLedgerEntry(
            trip=trip, expense=expense, actor=actor,
            event_type=ExpenseLedgerEventType.CONTRIBUTION_SET,
            payload={"user_id": str(user_id), "amount": str(amount)},
        ))

    if not contributions:
        return []

    # Reuse the locked IDs. One ordered upsert refreshes auto_now even for
    # unchanged payments, just like saving each contribution individually.
    ExpenseContribution.objects.bulk_create(
        contributions, update_conflicts=True, unique_fields=["expense", "user"],
        update_fields=["amount", "updated_by", "updated_at"],
    )
    if changed:
        _save_expense_change(expense)
    ExpenseLedgerEntry.objects.bulk_create(events)
    invalidate_trip_tab(trip.pk, "expenses")
    return contributions


@transaction.atomic
def set_contribution(
    *,
    trip_id,
    expense_id,
    target_user_id,
    actor,
    amount: Decimal,
    expected_updated_at=None,
) -> ExpenseContribution:
    trip, expense = _lock_contribution_expense(trip_id, expense_id, actor)
    _assert_expense_version(expense, expected_updated_at)
    normalized_amount = normalize_non_negative_currency_amount(amount, expense.currency_code)

    if not ExpenseParticipant.objects.filter(expense=expense, user_id=target_user_id).exists():
        raise ContributionUserNotParticipantError(
            "Contribution user must be in the expense participant snapshot."
        )

    contribution, created = ExpenseContribution.objects.select_for_update().get_or_create(
        expense=expense,
        user_id=target_user_id,
        defaults={
            "amount": normalized_amount,
            "updated_by": actor,
        },
    )
    previous_amount = Decimal("0") if created else contribution.amount
    if not created:
        contribution.amount = normalized_amount
        contribution.updated_by = actor
        contribution.save(update_fields=["amount", "updated_by", "updated_at"])

    if normalized_amount != previous_amount:
        _save_expense_change(expense)

    ExpenseLedgerEntry.objects.create(
        trip=trip,
        expense=expense,
        actor=actor,
        event_type=ExpenseLedgerEventType.CONTRIBUTION_SET,
        payload={
            "user_id": str(target_user_id),
            "amount": str(normalized_amount),
        },
    )

    invalidate_trip_tab(trip.id, "expenses")
    return contribution


def _expense_financials(expense: Expense) -> dict[str, object]:
    participants = list(expense.participants.all())
    contributions_by_user_id = {
        contribution.user_id: contribution.amount
        for contribution in expense.contributions.all()
    }
    paid_total = sum(contributions_by_user_id.values(), Decimal("0"))
    surplus = max(paid_total - expense.total_amount, Decimal("0"))
    missing = max(expense.total_amount - paid_total, Decimal("0"))

    personal_balances: dict[str, Decimal] = {}
    net_balances: dict[str, Decimal] = {}
    for participant in participants:
        user_key = str(participant.user_id)
        paid_amount = contributions_by_user_id.get(participant.user_id, Decimal("0"))
        personal_balance = paid_amount - participant.share_amount
        personal_balances[user_key] = personal_balance
        net_balances[user_key] = personal_balance

    if surplus > 0:
        collector_key = str(expense.collector_id)
        net_balances[collector_key] = net_balances.get(collector_key, Decimal("0")) - surplus

    return {
        "paid_amount": paid_total,
        "surplus_amount": surplus,
        "missing_amount": missing,
        "balances": net_balances,
        "personal_balances": personal_balances,
    }


EXPENSE_LIST_FILTERS = ("all", "attention", "missing", "overfunded")
EXPENSE_LIST_ORDERING = ("-created_at", "-id")
# Sums can outgrow one stored amount (14 digits); PostgreSQL numeric stays exact.
_MONEY_FIELD = DecimalField(max_digits=30, decimal_places=2)
_ZERO_MONEY = Value(Decimal("0"), output_field=_MONEY_FIELD)


def _paid_amount_expression():
    # A correlated sum keeps one row per expense, so trip totals can aggregate
    # it without multiplying amounts by the contribution count.
    paid = (
        ExpenseContribution.objects.filter(expense_id=OuterRef("pk"))
        .order_by()
        .values("expense_id")
        .annotate(total=Sum("amount"))
        .values("total")
    )
    return Coalesce(Subquery(paid, output_field=_MONEY_FIELD), _ZERO_MONEY, output_field=_MONEY_FIELD)


def _expenses_with_paid_amount(trip):
    return Expense.objects.filter(trip=trip).annotate(paid_amount=_paid_amount_expression())


def expense_bill_totals(trip) -> dict[str, object]:
    """Trip totals, list counts and the surplus each collector holds, read in one query.

    Aggregating over `paid_amount` in SQL repeats its subquery for every use, so
    this reads three values per bill and adds them here.
    """
    zero = Decimal("0")
    total_amount = paid_amount = surplus_amount = missing_amount = zero
    expense_count = missing_count = overfunded_count = 0
    surplus_held: dict[str, Decimal] = {}
    bills = _expenses_with_paid_amount(trip).values_list("collector_id", "total_amount", "paid_amount")
    for collector_id, total, paid in bills:
        expense_count += 1
        total_amount += total
        paid_amount += paid
        # Each bill is clamped before summing, like the per-expense financials
        # shown on each row, so one bill's surplus never hides another's gap.
        surplus = max(paid - total, zero)
        missing = max(total - paid, zero)
        surplus_amount += surplus
        missing_amount += missing
        if surplus:
            overfunded_count += 1
            key = str(collector_id)
            surplus_held[key] = surplus_held.get(key, zero) + surplus
        if missing:
            missing_count += 1
    return {
        "summary": {
            "total_amount": total_amount,
            "paid_amount": paid_amount,
            "surplus_amount": surplus_amount,
            "missing_amount": missing_amount,
        },
        "expense_count": expense_count,
        "expense_counts": {
            "all": expense_count,
            "attention": missing_count + overfunded_count,
            "missing": missing_count,
            "overfunded": overfunded_count,
        },
        "surplus_held": surplus_held,
    }


def _expense_totals(trip) -> dict[str, object]:
    totals = expense_bill_totals(trip)
    surplus_held = totals.pop("surplus_held")

    # Snapshots and contributions are both unique per (expense, user). Join
    # them on both keys so a share is never multiplied by the payer count.
    # A plain join is faster only while planner statistics are fresh. This
    # lookup always uses the unique index.
    contribution = (
        ExpenseContribution.objects.filter(expense_id=OuterRef("expense_id"), user_id=OuterRef("user_id"))
        .order_by()
        .values("amount")
    )
    personal_rows = (
        ExpenseParticipant.objects.filter(expense__trip=trip)
        .order_by()
        .values("user_id")
        .annotate(
            personal=Sum(
                Coalesce(Subquery(contribution, output_field=_MONEY_FIELD), _ZERO_MONEY, output_field=_MONEY_FIELD)
                - F("share_amount"),
                output_field=_MONEY_FIELD,
            )
        )
    )
    member_balances: dict[str, dict[str, Decimal]] = {
        str(row["user_id"]): {
            "balance": row["personal"],
            "personal_balance": row["personal"],
            "surplus_held": Decimal("0"),
        }
        for row in personal_rows
    }

    # The collector holds any surplus, which lowers what the group owes them.
    for user_id, held in surplus_held.items():
        entry = member_balances.setdefault(
            user_id, {"balance": Decimal("0"), "personal_balance": Decimal("0"), "surplus_held": Decimal("0")},
        )
        entry["balance"] -= held
        entry["surplus_held"] += held

    return {**totals, "member_balances": member_balances}


def expense_row_financials(expense: Expense) -> dict[str, Decimal]:
    """Per-row amounts from a `paid_amount` annotation, matching `_expense_financials`."""
    paid_total = expense.paid_amount
    return {
        "paid_amount": paid_total,
        "surplus_amount": max(paid_total - expense.total_amount, Decimal("0")),
        "missing_amount": max(expense.total_amount - paid_total, Decimal("0")),
    }


def expense_rows(expenses) -> list[dict[str, object]]:
    return [{"expense": expense, "financials": expense_row_financials(expense)} for expense in expenses]


def get_expense_dashboard_access(*, trip_id, actor) -> tuple[Trip, TripMember]:
    return _get_member_trip(trip_id, actor)


def list_dashboard_expenses(trip, *, filter: str = "all", query: str = ""):
    """Rows for the paginated dashboard list, newest first, with a `paid_amount` annotation."""
    expenses = _expenses_with_paid_amount(trip).select_related("collector").only(
        "trip_id", "title", "description", "total_amount", "currency_code", "split_mode",
        "collector_id", "locked_at", "created_at", "updated_at",
        "collector__id", "collector__display_name", "collector__identify_name", "collector__identify_code",
    )
    if filter == "missing":
        expenses = expenses.filter(paid_amount__lt=F("total_amount"))
    elif filter == "overfunded":
        expenses = expenses.filter(paid_amount__gt=F("total_amount"))
    elif filter == "attention":
        expenses = expenses.exclude(paid_amount=F("total_amount"))
    query = query.strip()
    if query:
        expenses = expenses.annotate(
            collector_tag=Concat(
                "collector__identify_name", Value("#"), "collector__identify_code", output_field=CharField(),
            ),
        ).filter(
            Q(title__icontains=query)
            | Q(description__icontains=query)
            | Q(collector__display_name__icontains=query)
            | Q(collector_tag__icontains=query)
        )
    return expenses.order_by(*EXPENSE_LIST_ORDERING)


def expense_dashboard_etag(trip, membership, *, variant: Sequence[str] = ()) -> str:
    """A version tag for one viewer's dashboard response, without building it.

    Every expense, contribution, settlement and transfer write appends a ledger
    entry under the trip lock, so the entry count and newest time change with
    each committed write. Member profile edits change the names shown in rows.
    """
    version = (
        Trip.objects.filter(pk=trip.pk)
        .annotate(
            ledger_count=Subquery(
                ExpenseLedgerEntry.objects.filter(trip_id=OuterRef("pk")).order_by()
                .values("trip_id").annotate(count=Count("pk")).values("count")
            ),
            ledger_latest=Subquery(
                ExpenseLedgerEntry.objects.filter(trip_id=OuterRef("pk")).order_by()
                .values("trip_id").annotate(latest=Max("created_at")).values("latest")
            ),
            people_latest=Subquery(
                TripMember.objects.filter(trip_id=OuterRef("pk")).order_by()
                .values("trip_id").annotate(latest=Max("user__updated_at")).values("latest")
            ),
        )
        .values_list("ledger_count", "ledger_latest", "people_latest")
        .get()
    )
    facts = [
        "expense-dashboard-v1",
        str(membership.user_id),
        membership.role,
        trip.currency_code,
        str(trip.budget_estimate),
        *[str(value) for value in version],
        *variant,
    ]
    digest = hashlib.sha256(json.dumps(facts).encode()).hexdigest()[:32]
    return f'"{digest}"'


def build_expense_dashboard(*, trip_id, actor) -> dict[str, object]:
    trip, membership = _get_member_trip(trip_id, actor)
    return expense_dashboard_summary(trip, membership)


def expense_dashboard_summary(trip, membership) -> dict[str, object]:
    """Trip totals, balances and settlement. List rows are paginated separately."""
    return {
        "trip": trip,
        "currency_code": trip.currency_code,
        "settlement": _active_settlement(trip, prefetch_transfers=True),
        "permissions": {"can_manage_expenses": membership.role == TripRole.CAPTAIN},
        **_expense_totals(trip),
    }


@transaction.atomic
def build_expense_report(*, trip_id, actor):
    # Keep the report's separate reads consistent with expense, transfer and
    # roster writes. Writers lock the trip FOR UPDATE, so FOR SHARE excludes
    # them while concurrent report readers proceed together.
    trip, membership = _get_active_trip_membership_for_share(trip_id, actor)
    dashboard = expense_dashboard_summary(trip, membership)
    dashboard["expenses"] = expense_rows(
        _expenses_with_paid_amount(trip).select_related("collector").order_by(*EXPENSE_LIST_ORDERING)
    )
    active = set(trip.memberships.filter(status=MemberStatus.ACTIVE).values_list("user_id", flat=True))
    # Keep the saved name from the newest expense that includes this person, even after departure.
    # The window adds up every saved share before DISTINCT ON keeps one row per person.
    snapshots = (
        ExpenseParticipant.objects.filter(expense__trip=trip)
        .annotate(share_total=Window(Sum("share_amount"), partition_by="user_id"))
        .order_by("user_id", "-expense__created_at", "-expense_id")
        .distinct("user_id")
        .values_list("user_id", "display_name_snapshot", "identify_tag_snapshot", "share_total")
    )
    people = []
    for user_id, display_name, identify_tag, share_amount in snapshots:
        balance = dashboard["member_balances"][str(user_id)]
        people.append({
            "user_id": str(user_id),
            "display_name": display_name,
            "identify_tag": identify_tag,
            "former": user_id not in active,
            "share_amount": share_amount,
            # Personal balance is contributions minus share, before deducting funds held.
            "contributed_amount": share_amount + balance["personal_balance"],
            "surplus_held": balance["surplus_held"],
            "net_amount": balance["balance"],
        })
    dashboard["people"] = sorted(people, key=lambda p: (-p["share_amount"], p["user_id"]))
    return dashboard


def build_expense_detail(*, trip_id, expense_id, actor) -> dict[str, object]:
    trip, membership = _get_member_trip(trip_id, actor)
    try:
        expense = (
            Expense.objects.filter(trip=trip)
            .select_related("collector", "created_by")
            .prefetch_related(
                Prefetch(
                    "participants",
                    queryset=ExpenseParticipant.objects.select_related("user").order_by(
                        "created_at",
                        "id",
                    ),
                ),
                Prefetch(
                    "contributions",
                    queryset=ExpenseContribution.objects.select_related("user"),
                ),
            )
            .get(pk=expense_id)
        )
    except Expense.DoesNotExist:
        raise ExpenseNotFoundError("Expense not found.")

    return {
        "trip": trip,
        "expense": expense,
        "financials": _expense_financials(expense),
        "permissions": {"can_manage_expenses": membership.role == TripRole.CAPTAIN},
    }


_OMITTED = object()


def _selected_members(
    trip, participant_ids, *, check_participant_order=False, participant_membership_ids=None, retained=None,
):
    # The trip lock serializes this read with joining, leaving and removal.
    active_members = (
        TripMember.objects.select_related("user")
        .filter(trip=trip, status=MemberStatus.ACTIVE)
        .order_by("joined_at", "id")
    )
    if participant_ids is _OMITTED:
        if participant_membership_ids is not None:
            raise ExpenseServiceError("Select the reviewed participants.")
        selected = None
    else:
        if not isinstance(participant_ids, (list, tuple)) or not participant_ids:
            raise ExpenseServiceError("Select at least one participant.")
        try:
            ordered = [UUID(str(value)) for value in participant_ids]
        except ValueError as exc:
            raise ExpenseServiceError("Invalid participant ID.") from exc
        selected = set(ordered)
        if len(selected) != len(participant_ids):
            raise ExpenseServiceError("Choose each participant only once.")
        # The split and proposal snapshots only need the user's name and tag.
        active_members = active_members.filter(user_id__in=selected).only(
            "trip_id", "role", "status", "joined_at", "left_at",
            "user__display_name", "user__identify_name", "user__identify_code",
        )

    members = list(active_members)
    if retained:
        # An edit may keep saved former participants. They follow the active
        # members in saved order; anyone else must still be active.
        active = {member.user_id for member in members}
        members.extend(
            row for user_id, row in retained.items()
            if user_id not in active and (selected is None or user_id in selected)
        )
    if selected is None:
        return members
    if len(members) != len(selected):
        raise ExpenseServiceError("Select only active trip members. Refresh the trip to check who is still active.")
    if (
        (check_participant_order or participant_membership_ids is not None)
        and ordered != [member.user_id for member in members]
    ) or (participant_membership_ids is not None and participant_membership_ids != [m.pk for m in members]):
        raise ParticipantConflictError("The group changed. Reload the trip and review the split.")
    return members


def _split_record(expense, rows):
    return {
        "mode": expense.split_mode,
        "shares": [
            {
                "user_id": str(row.user_id),
                "amount": str(row.share_amount),
                "percentage": str(row.percentage) if row.percentage is not None else None,
            }
            for row in rows
        ],
    }


def _write_snapshot(expense, members, previous, split_values):
    # An unchanged group keeps its original ordering and former members.
    group = members if members is not None else list(previous.values())
    shares = split_expense_amount(
        expense.total_amount, expense.currency_code, [row.user_id for row in group], expense.split_mode, split_values,
    )
    rows = []
    for member, share in zip(group, shares, strict=True):
        participant = previous.get(member.user_id) or ExpenseParticipant(
            expense=expense,
            user=member.user,
            display_name_snapshot=member.user.display_name,
            identify_tag_snapshot=member.user.identify_tag,
        )
        participant.share_amount = share
        participant.percentage = split_values[member.user_id] if expense.split_mode == SplitMode.PERCENTAGE else None
        rows.append(participant)
    if members is None:
        ExpenseParticipant.objects.bulk_update(rows, ["share_amount", "percentage"])
    else:
        # Reinsert in canonical order for subsequent amount-only edits. Retain
        # the original identity and name snapshots of continuing participants.
        if previous:
            expense.participants.all().delete()
        ExpenseParticipant.objects.bulk_create(rows)
    return _split_record(expense, rows)


@transaction.atomic
def create_expense(
    *,
    trip_id,
    actor,
    title: str,
    total_amount: Decimal,
    description: str = "",
    collector=None,
    collector_id=None,
    participant_ids=_OMITTED,
    participant_membership_ids: list[UUID] | None = None,
    request_id: UUID | None = None,
    check_participant_order: bool = False,
    currency_code: str | None = None,
    split_mode: str = SplitMode.EQUAL,
    split_values: dict[UUID, Decimal] | None = None,
) -> Expense:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")
    _assert_trip_open_for_expenses(trip)
    if _active_settlement(trip) is not None:
        raise SettlementAlreadyFinalizedError("Finalized trips cannot accept new expenses.")
    if currency_code is not None and currency_code != trip.currency_code:
        raise ParticipantConflictError("The trip currency changed. Reload the trip and check the amount.")

    members = _selected_members(
        trip, participant_ids, check_participant_order=check_participant_order,
        participant_membership_ids=participant_membership_ids,
    )
    normalized_total_amount = normalize_currency_amount(total_amount, trip.currency_code)
    if collector_id is not None:
        collector = _get_active_member_user(trip, collector_id)
    else:
        collector = collector or actor
    if collector.id not in {member.user_id for member in members}:
        raise CollectorNotParticipantError("Select the collector as a participant or choose another collector.")

    # The trip lock serializes retries. The creation event survives deletion and
    # a digest binds the original request without copying names or notes into it.
    replay = {}
    if request_id is not None:
        fields = [
            title, description, normalized_total_amount, trip.currency_code, collector.id,
            [member.pk for member in members], split_mode, sorted((split_values or {}).items()),
        ]
        digest = hashlib.sha256(json.dumps(fields, default=str).encode()).hexdigest()
        previous = ExpenseLedgerEntry.objects.filter(
            trip=trip, actor=actor, event_type=ExpenseLedgerEventType.EXPENSE_CREATED,
            payload__request_id=str(request_id),
        ).select_related("expense").first()
        if previous:
            if previous.expense_id and previous.payload.get("request_digest") == digest:
                return previous.expense
            raise ParticipantConflictError("This submission was already received. Refresh expenses.")
        replay = {"request_id": str(request_id), "request_digest": digest}

    expense = Expense.objects.create(
        trip=trip,
        title=title,
        description=description,
        total_amount=normalized_total_amount,
        split_mode=split_mode,
        currency_code=trip.currency_code,
        collector=collector,
        created_by=actor,
    )

    split = _write_snapshot(expense, members, {}, split_values)

    ExpenseLedgerEntry.objects.create(
        trip=trip,
        expense=expense,
        actor=actor,
        event_type=ExpenseLedgerEventType.EXPENSE_CREATED,
        payload={
            "expense_id": str(expense.id),
            "total_amount": str(expense.total_amount),
            "currency_code": expense.currency_code,
            "participant_ids": [str(member.user_id) for member in members],
            "split": split,
            **replay,
        },
    )

    invalidate_trip_tab(trip.id, "expenses")
    return expense


@transaction.atomic
def update_expense(
    *,
    trip_id,
    expense_id,
    actor,
    title: str | None = None,
    description: str | None = None,
    total_amount: Decimal | None = None,
    collector_id=None,
    update_collector: bool = False,
    participant_ids=_OMITTED,
    check_participant_order: bool = False,
    expected_participant_ids: Sequence[UUID] | None = None,
    expected_updated_at=None,
    split_mode: str | None = None,
    split_values: dict[UUID, Decimal] | None = None,
) -> Expense:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")

    _assert_trip_open_for_expenses(trip)
    expense = _get_expense_for_update(trip, expense_id)
    _assert_expense_unlocked(expense)

    if expected_updated_at is not None and expected_updated_at != expense.updated_at:
        raise ParticipantConflictError("This expense changed. Reopen it and review the split.")
    if split_mode is not None and expected_updated_at is None:
        raise ExpenseServiceError("Reopen the expense before replacing the split.")
    if split_values is not None and split_mode is None:
        raise ExpenseServiceError("Select a split method for these shares.")

    changed_fields: list[str] = []
    ledger_payload: dict[str, object] = {"expense_id": str(expense.id)}

    if title is not None and title != expense.title:
        expense.title = title
        changed_fields.append("title")
        ledger_payload["title"] = title

    if description is not None and description != expense.description:
        expense.description = description
        changed_fields.append("description")
        ledger_payload["description"] = description

    if total_amount is not None:
        normalized_total_amount = normalize_currency_amount(total_amount, expense.currency_code)
        if normalized_total_amount != expense.total_amount:
            expense.total_amount = normalized_total_amount
            changed_fields.append("total_amount")
            ledger_payload["total_amount"] = str(normalized_total_amount)

    participants = list(expense.participants.select_for_update().order_by("created_at", "id"))
    saved = {row.user_id: row for row in participants}
    if expected_participant_ids is not None and list(saved) != list(expected_participant_ids):
        raise ParticipantConflictError("The split changed. Reload the expense and review the participants.")

    if update_collector:
        collector = _get_active_member_user(trip, collector_id)
        if collector.id != expense.collector_id:
            expense.collector = collector
            changed_fields.append("collector")
            ledger_payload["collector_id"] = str(collector.id)

    members = None
    selected = saved.keys()
    if participant_ids is not _OMITTED:
        members = _selected_members(
            trip, participant_ids, check_participant_order=check_participant_order, retained=saved,
        )
        selected = {member.user_id for member in members}
    if expense.collector_id not in selected:
        raise CollectorNotParticipantError("Select the collector as a participant or choose another collector.")

    group_changed = members is not None and selected != saved.keys()
    if group_changed:
        if expense.contributions.filter(amount__gt=0).exclude(user_id__in=selected).exists():
            raise ParticipantConflictError(
                "Keep participants who have contributed. Correct their contribution first if it was recorded in error."
            )
        ledger_payload["previous_participant_ids"] = [str(uid) for uid in saved]
        ledger_payload["participant_ids"] = [str(member.user_id) for member in members]

    if group_changed or "total_amount" in changed_fields or split_mode is not None:
        ledger_payload["previous_split"] = _split_record(expense, participants)
        if split_mode is not None:
            expense.split_mode = split_mode
            changed_fields.append("split_mode")
        elif expense.split_mode != SplitMode.EQUAL:
            if group_changed or expense.split_mode == SplitMode.AMOUNT:
                raise ParticipantConflictError("Edit the custom shares in Expenses to match the new group or total.")
            split_values = {row.user_id: row.percentage for row in participants}
        ledger_payload["split"] = _write_snapshot(expense, members if group_changed else None, saved, split_values)

    if changed_fields or group_changed:
        _save_expense_change(expense, changed_fields)
        ExpenseLedgerEntry.objects.create(
            trip=trip,
            expense=expense,
            actor=actor,
            event_type=ExpenseLedgerEventType.EXPENSE_UPDATED,
            payload=ledger_payload,
        )
        invalidate_trip_tab(trip.id, "expenses")

    return expense


@transaction.atomic
def delete_expense(*, trip_id, expense_id, actor, expected_updated_at=None) -> None:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")

    _assert_trip_open_for_expenses(trip)
    expense = _get_expense_for_update(trip, expense_id)
    _assert_expense_unlocked(expense)
    _assert_expense_version(expense, expected_updated_at)

    # Snapshot contributions so the audit trail survives the cascade delete.
    quantum = currency_amount_quantum(expense.currency_code)
    contributions_snapshot = [
        {
            "user_id": str(user_id),
            "amount": str(amount.quantize(quantum)),
        }
        for user_id, amount in ExpenseContribution.objects.filter(expense=expense)
        .order_by("id")
        .values_list("user_id", "amount")
    ]

    ExpenseLedgerEntry.objects.create(
        trip=trip,
        actor=actor,
        event_type=ExpenseLedgerEventType.EXPENSE_DELETED,
        payload={
            "expense_id": str(expense.id),
            "title": expense.title,
            "total_amount": str(expense.total_amount),
            "currency_code": expense.currency_code,
            "contributions": contributions_snapshot,
            "split": _split_record(expense, expense.participants.all()),
        },
    )
    invalidate_trip_tab(trip.id, "expenses")
    expense.delete()


@transaction.atomic
def finalize_settlement(*, trip_id, actor, request_id: UUID | None = None) -> TripSettlement:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")

    # Like expense creation, the finalized event carries the retry key under the trip lock.
    # A replay still returns the settlement after the trip completes.
    if request_id is not None:
        previous = ExpenseLedgerEntry.objects.filter(
            trip=trip, actor=actor, event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED,
            payload__request_id=str(request_id),
        ).first()
        if previous is not None:
            active = _active_settlement(trip, prefetch_transfers=True)
            if active is not None and str(active.pk) == previous.payload.get("settlement_id"):
                return active
            raise SettlementNotFinalizedError("This settlement changed. Refresh expenses before finalizing again.")
    _assert_trip_open_for_expenses(trip)

    if _active_settlement(trip) is not None:
        raise SettlementAlreadyFinalizedError("This trip already has a finalized settlement.")

    locked_expenses = list(Expense.objects.select_for_update().filter(trip=trip).order_by("id"))
    if not locked_expenses:
        raise SettlementEmptyError("Add at least one expense before finalizing settlement.")

    # The trip lock taken above keeps membership, bills and settlements unchanged from here.
    totals = _expense_totals(trip)
    missing_amount = totals["summary"]["missing_amount"]
    if missing_amount > 0:
        raise SettlementUnderfundedError(
            f"Cannot finalize settlement while {missing_amount} {trip.currency_code} is still missing."
        )
    balances = {
        user_id: row["balance"]
        for user_id, row in totals["member_balances"].items()
    }
    transfer_rows = build_settlement_transfers(balances)
    # Balances add up across expenses, so one payment can exceed the amount a
    # transfer can store. Refuse before writing instead of failing the insert.
    if any(row["amount"] > EXPENSE_AMOUNT_MAX_VALUE for row in transfer_rows):
        raise SettlementTransferTooLargeError(
            "A single payment in this settlement would be larger than "
            f"{EXPENSE_AMOUNT_MAX_VALUE.quantize(currency_amount_quantum(trip.currency_code), ROUND_DOWN):,f} "
            f"{trip.currency_code}. "
            "Split the largest expenses between more people before finalizing."
        )
    now = timezone.now()

    try:
        settlement = TripSettlement.objects.create(
            trip=trip,
            status=SettlementStatus.FINALIZED,
            finalized_by=actor,
            finalized_at=now,
        )
    except IntegrityError as exc:
        raise SettlementAlreadyFinalizedError(
            "This trip already has a finalized settlement."
        ) from exc
    Expense.objects.filter(trip=trip).update(locked_at=now)
    SettlementTransfer.objects.bulk_create(
        [
            SettlementTransfer(
                settlement=settlement,
                payer_id=transfer["payer"],
                recipient_id=transfer["recipient"],
                amount=transfer["amount"],
            )
            for transfer in transfer_rows
        ]
    )
    ExpenseLedgerEntry.objects.create(
        trip=trip,
        actor=actor,
        event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED,
        payload={
            "settlement_id": str(settlement.id),
            "transfer_count": len(transfer_rows),
            **({"request_id": str(request_id)} if request_id is not None else {}),
        },
    )

    invalidate_trip_tab(trip.id, "expenses")
    return _saved_settlement(trip, settlement.pk)


@transaction.atomic
def reopen_settlement(*, trip_id, actor, expected_settlement_id: UUID | None = None) -> TripSettlement:
    trip, membership = _get_member_trip(trip_id, actor, for_update=True)
    if membership.role != TripRole.CAPTAIN:
        raise TripPermissionError("Only the trip captain can perform this action.")
    _assert_trip_open_for_expenses(trip)

    settlement = _active_settlement(trip, for_update=True)
    if settlement is None:
        raise SettlementNotFinalizedError("This trip does not have a finalized settlement.")
    if expected_settlement_id is not None and settlement.pk != expected_settlement_id:
        raise SettlementNotFinalizedError("The requested settlement is no longer active.")

    # Sending and confirming also lock the trip first, so neither can race this check.
    if settlement.transfers.filter(
        Q(payer_marked_sent_at__isnull=False) | Q(recipient_confirmed_at__isnull=False)
    ).exists():
        raise SettlementTransferActivityError(
            "This settlement cannot be reopened after a transfer is marked sent or received. "
            "Use the existing transfer list to track payments."
        )

    now = timezone.now()
    settlement.status = SettlementStatus.REOPENED
    settlement.reopened_by = actor
    settlement.reopened_at = now
    settlement.save(update_fields=["status", "reopened_by", "reopened_at"])
    Expense.objects.filter(trip=trip).update(locked_at=None)
    ExpenseLedgerEntry.objects.create(
        trip=trip,
        actor=actor,
        event_type=ExpenseLedgerEventType.SETTLEMENT_REOPENED,
        payload={
            "settlement_id": str(settlement.id),
            "in_flight_transfers": [],
        },
    )

    invalidate_trip_tab(trip.id, "expenses")
    return _saved_settlement(trip, settlement.pk)


@transaction.atomic
def mark_transfer_sent(*, trip_id, transfer_id, actor) -> SettlementTransfer:
    trip, transfer = _get_transfer_action_context(trip_id, transfer_id, actor)

    if transfer.payer_id != actor.id:
        raise NotTransferPayerError("Only the transfer payer can mark it sent.")

    if transfer.payer_marked_sent_at is not None:
        return transfer

    transfer.payer_marked_sent_at = timezone.now()
    transfer.save(update_fields=["payer_marked_sent_at"])
    ExpenseLedgerEntry.objects.create(
        trip=trip,
        actor=actor,
        event_type=ExpenseLedgerEventType.TRANSFER_MARKED_SENT,
        payload={
            "settlement_id": str(transfer.settlement_id),
            "transfer_id": str(transfer.id),
        },
    )
    _refresh_transfer_ai_action_drafts(
        trip_id=trip.id,
        transfer_id=transfer.id,
    )

    invalidate_trip_tab(trip.id, "expenses")
    return transfer


@transaction.atomic
def confirm_transfer_received(*, trip_id, transfer_id, actor) -> SettlementTransfer:
    trip, transfer = _get_transfer_action_context(trip_id, transfer_id, actor)

    if transfer.recipient_id != actor.id:
        raise NotTransferRecipientError("Only the transfer recipient can confirm receipt.")

    if transfer.recipient_confirmed_at is not None:
        return transfer

    if transfer.payer_marked_sent_at is None:
        raise TransferNotSentError("Transfer must be marked sent before receipt can be confirmed.")

    transfer.recipient_confirmed_at = timezone.now()
    transfer.save(update_fields=["recipient_confirmed_at"])
    ExpenseLedgerEntry.objects.create(
        trip=trip,
        actor=actor,
        event_type=ExpenseLedgerEventType.TRANSFER_CONFIRMED_RECEIVED,
        payload={
            "settlement_id": str(transfer.settlement_id),
            "transfer_id": str(transfer.id),
        },
    )
    _refresh_transfer_ai_action_drafts(
        trip_id=trip.id,
        transfer_id=transfer.id,
    )

    invalidate_trip_tab(trip.id, "expenses")
    return transfer
