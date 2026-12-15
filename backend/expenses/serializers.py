from __future__ import annotations

import re
from decimal import Decimal

from rest_framework import serializers

from expenses.models import EXPENSE_TITLE_MAX_LENGTH, SplitMode
from expenses.services import EXPENSE_LIST_FILTERS, currency_amount_quantum

# Matches the web search box. Longer than any title so a pasted title still searches.
EXPENSE_SEARCH_MAX_LENGTH = 200


def format_decimal(value: Decimal, currency_code: str | None = None) -> str:
    if currency_code:
        quantum = currency_amount_quantum(currency_code)
        decimal_places = max(0, -quantum.as_tuple().exponent)
        return format(value.quantize(quantum), f".{decimal_places}f")

    formatted = format(value, "f")
    if "." not in formatted:
        return formatted
    return formatted.rstrip("0").rstrip(".") or "0"


class SplitValueSerializer(serializers.Serializer):
    user_id = serializers.UUIDField()
    value = serializers.CharField(max_length=15)

    def to_internal_value(self, data):
        if isinstance(data, dict) and not isinstance(data.get("value"), str):
            raise serializers.ValidationError({"value": "Enter the share as a decimal string."})
        return super().to_internal_value(data)

    def validate_value(self, value):
        if not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?", value):
            raise serializers.ValidationError("Enter a nonnegative decimal with at most two decimal places.")
        return Decimal(value)


class ParticipantSelectionSerializer(serializers.Serializer):
    participant_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, required=False)
    check_participant_order = serializers.BooleanField(required=False)
    split_mode = serializers.ChoiceField(choices=SplitMode.choices, required=False)
    split_values = SplitValueSerializer(many=True, allow_empty=False, required=False)

    def validate_split_values(self, rows):
        values = {row["user_id"]: row["value"] for row in rows}
        if len(values) != len(rows):
            raise serializers.ValidationError("Enter each person's share only once.")
        return values


class CreateExpenseSerializer(ParticipantSelectionSerializer):
    request_id = serializers.UUIDField(required=False)
    participant_membership_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, required=False)
    currency_code = serializers.CharField(min_length=3, max_length=3, required=False)
    title = serializers.CharField(max_length=EXPENSE_TITLE_MAX_LENGTH)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    total_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    collector_id = serializers.UUIDField(required=False)


class UpdateExpenseSerializer(ParticipantSelectionSerializer):
    expected_updated_at = serializers.DateTimeField(required=False)
    expected_participant_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, required=False)
    title = serializers.CharField(max_length=EXPENSE_TITLE_MAX_LENGTH, required=False)
    description = serializers.CharField(required=False, allow_blank=True)
    total_amount = serializers.DecimalField(
        max_digits=14,
        decimal_places=2,
        min_value=Decimal("0.01"),
        required=False,
    )
    collector_id = serializers.UUIDField(required=False)


class SetContributionSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"))
    expected_updated_at = serializers.DateTimeField(required=False)


class DeleteExpenseSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField(required=False)


class FinalizeSettlementSerializer(serializers.Serializer):
    request_id = serializers.UUIDField(required=False)


def serialize_user(user) -> dict[str, object]:
    return {
        "id": str(user.id),
        "display_name": user.display_name,
        "identify_tag": user.identify_tag,
    }


class ExpenseResponseSerializer(serializers.Serializer):
    def to_representation(self, expense):
        return {
            "id": str(expense.id),
            "split_mode": expense.split_mode,
            "title": expense.title,
            "description": expense.description,
            "total_amount": format_decimal(expense.total_amount, expense.currency_code),
            "currency_code": expense.currency_code,
            "locked_at": expense.locked_at,
            "created_at": expense.created_at,
        }


class ContributionResponseSerializer(serializers.Serializer):
    def to_representation(self, contribution):
        return {
            "id": str(contribution.id),
            "user": serialize_user(contribution.user),
            "amount": format_decimal(contribution.amount, contribution.expense.currency_code),
            "updated_at": contribution.updated_at,
        }


class SettlementTransferSerializer(serializers.Serializer):
    def to_representation(self, transfer):
        currency_code = self.context.get("currency_code") or transfer.settlement.trip.currency_code
        return {
            "id": str(transfer.id),
            "payer": serialize_user(transfer.payer),
            "recipient": serialize_user(transfer.recipient),
            "amount": format_decimal(transfer.amount, currency_code),
            "payer_marked_sent_at": transfer.payer_marked_sent_at,
            "recipient_confirmed_at": transfer.recipient_confirmed_at,
        }


class MyPaymentSerializer(SettlementTransferSerializer):
    def to_representation(self, transfer):
        trip = transfer.settlement.trip
        return {
            **super().to_representation(transfer),
            "trip_id": str(trip.id),
            "trip_name": trip.name,
            "currency_code": trip.currency_code,
        }


class TripSettlementSerializer(serializers.Serializer):
    def to_representation(self, settlement):
        currency_code = settlement.trip.currency_code
        return {
            "id": str(settlement.id),
            "status": settlement.status,
            "finalized_at": settlement.finalized_at,
            "transfers": SettlementTransferSerializer(
                settlement.transfers.all(),
                many=True,
                context={"currency_code": currency_code},
            ).data,
        }


def _expense_status(financials: dict[str, object]) -> str:
    if financials["surplus_amount"] > 0:
        return "OVERFUNDED"
    if financials["missing_amount"] == 0:
        return "FUNDED"
    return "UNDERFUNDED"


def serialize_dashboard_response(dashboard: dict[str, object], *, request_user) -> dict[str, object]:
    currency_code = dashboard["currency_code"]
    budget = dashboard["trip"].budget_estimate
    member_balances = {
        user_id: {"balance": format_decimal(row["balance"], currency_code)}
        for user_id, row in dashboard["member_balances"].items()
    }
    request_user_key = str(request_user.id)
    request_user_row = dashboard["member_balances"].get(request_user_key)
    if request_user_row:
        my_balance = {
            "balance": format_decimal(request_user_row["personal_balance"], currency_code),
            "surplus_held": format_decimal(request_user_row["surplus_held"], currency_code),
        }
    else:
        my_balance = {
            "balance": format_decimal(Decimal("0"), currency_code),
            "surplus_held": format_decimal(Decimal("0"), currency_code),
        }

    return {
        "currency_code": currency_code,
        "budget_estimate": format_decimal(budget, currency_code) if budget is not None else None,
        "summary": {
            "total_amount": format_decimal(dashboard["summary"]["total_amount"], currency_code),
            "paid_amount": format_decimal(dashboard["summary"]["paid_amount"], currency_code),
            "missing_amount": format_decimal(dashboard["summary"]["missing_amount"], currency_code),
            "surplus_amount": format_decimal(dashboard["summary"]["surplus_amount"], currency_code),
        },
        "permissions": dashboard["permissions"],
        "my_balance": my_balance,
        "member_balances": member_balances,
        "settlement": (
            TripSettlementSerializer(dashboard["settlement"]).data
            if dashboard.get("settlement") is not None
            else None
        ),
        "expenses": [
            {
                "id": str(row["expense"].id),
                "split_mode": row["expense"].split_mode,
                "updated_at": row["expense"].updated_at,
                "title": row["expense"].title,
                "description": row["expense"].description,
                "total_amount": format_decimal(row["expense"].total_amount, row["expense"].currency_code),
                "paid_amount": format_decimal(row["financials"]["paid_amount"], row["expense"].currency_code),
                "missing_amount": format_decimal(row["financials"]["missing_amount"], row["expense"].currency_code),
                "surplus_amount": format_decimal(row["financials"]["surplus_amount"], row["expense"].currency_code),
                "currency_code": row["expense"].currency_code,
                "status": _expense_status(row["financials"]),
                "collector": serialize_user(row["expense"].collector),
                "locked": row["expense"].locked_at is not None,
            }
            for row in dashboard["expenses"]
        ],
    }


class ExpenseDashboardQuerySerializer(serializers.Serializer):
    filter = serializers.ChoiceField(choices=EXPENSE_LIST_FILTERS, required=False, default="all")
    q = serializers.CharField(
        required=False, allow_blank=True, default="", max_length=EXPENSE_SEARCH_MAX_LENGTH,
    )


def serialize_dashboard_page_response(
    dashboard: dict[str, object], *, request_user, next_link: str | None,
) -> dict[str, object]:
    # Totals and filter counts cover the whole trip. `expenses` is one page.
    return {
        **serialize_dashboard_response(dashboard, request_user=request_user),
        "expense_count": dashboard["expense_count"],
        "expense_counts": dashboard["expense_counts"],
        "next": next_link,
    }


def serialize_report_response(report, *, request_user):
    dashboard = serialize_dashboard_response(report, request_user=request_user)
    return {
        "currency_code": dashboard["currency_code"],
        "summary": dashboard["summary"],
        "expenses": dashboard["expenses"],
        "settlement": dashboard["settlement"],
        "people": [
            {
                **person,
                **{
                    field: format_decimal(person[field], report["currency_code"])
                    for field in ("share_amount", "contributed_amount", "surplus_held", "net_amount")
                },
            }
            for person in report["people"]
        ],
    }


def serialize_expense_detail_response(detail: dict[str, object]) -> dict[str, object]:
    expense = detail["expense"]
    financials = detail["financials"]
    contributions_by_user_id = {
        contribution.user_id: contribution.amount
        for contribution in expense.contributions.all()
    }

    return {
        "id": str(expense.id),
        "split_mode": expense.split_mode,
        "updated_at": expense.updated_at,
        "title": expense.title,
        "description": expense.description,
        "total_amount": format_decimal(expense.total_amount, expense.currency_code),
        "paid_amount": format_decimal(financials["paid_amount"], expense.currency_code),
        "missing_amount": format_decimal(financials["missing_amount"], expense.currency_code),
        "surplus_amount": format_decimal(financials["surplus_amount"], expense.currency_code),
        "currency_code": expense.currency_code,
        "status": _expense_status(financials),
        "collector": serialize_user(expense.collector),
        "locked": expense.locked_at is not None,
        "locked_at": expense.locked_at,
        "created_at": expense.created_at,
        "permissions": detail["permissions"],
        "participants": [
            {
                "user_id": str(participant.user_id),
                "display_name": participant.display_name_snapshot,
                "identify_tag": participant.identify_tag_snapshot,
                "share_amount": format_decimal(participant.share_amount, expense.currency_code),
                "percentage": format_decimal(participant.percentage) if participant.percentage is not None else None,
                "contributed_amount": format_decimal(
                    contributions_by_user_id.get(participant.user_id, Decimal("0")),
                    expense.currency_code,
                ),
                "balance": format_decimal(
                    financials["personal_balances"].get(str(participant.user_id), Decimal("0")),
                    expense.currency_code,
                ),
                "surplus_held": format_decimal(
                    financials["surplus_amount"]
                    if str(participant.user_id) == str(expense.collector_id)
                    else Decimal("0"),
                    expense.currency_code,
                ),
            }
            for participant in expense.participants.all()
        ],
    }
