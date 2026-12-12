"""Server-owned membership snapshot for an all-member equal expense draft."""

from decimal import Decimal

from ai.agent.payload_validation import currency_amount_validation_error, is_missing_value
from expenses.services import split_amount_evenly
from trips.models import MemberStatus


def active_expense_members(trip):
    return trip.memberships.filter(status=MemberStatus.ACTIVE).order_by("joined_at", "id")


def expense_participants(memberships):
    rows = []
    for member in memberships:
        user = member.user
        label = user.display_name
        if user.identify_tag:
            label = f"{label} ({user.identify_tag})"
        rows.append({"membership_id": str(member.pk), "user_id": str(member.user_id), "label": label})
    return rows


def reviewed_participants(draft):
    rows = draft.preconditions.get("expense_participants") if isinstance(draft.preconditions, dict) else None
    if not isinstance(rows, list) or not all(
        isinstance(row, dict) and isinstance(row.get("label"), str) and row["label"]
        and row.get("membership_id") and row.get("user_id") for row in rows
    ):
        return []
    return rows


def matching_participant_ids(draft):
    # The caller holds the trip lock. Membership IDs catch a leave and rejoin
    # even when user IDs and rounding order are unchanged. Roles can change.
    rows = reviewed_participants(draft)
    current = active_expense_members(draft.trip).values_list("id", "user_id")
    if [(row["membership_id"], row["user_id"]) for row in rows] != [
        (str(pk), str(user_id)) for pk, user_id in current
    ]:
        return []
    return [row["user_id"] for row in rows]


def split_review_display(draft, rows):
    meta = [field for field in draft.display.get("meta", []) if field["label"] != "Split"]
    if not rows:
        split = {"label": "Split", "value": "Unavailable"}
    else:
        labels = [row["label"] for row in rows]
        currency = draft.payload.get("currency_code")
        total = draft.payload.get("total_amount")
        # Missing or invalid amounts still need input before shares can be shown.
        if currency and not is_missing_value(total) and not currency_amount_validation_error(total, currency_code=currency):
            shares = split_amount_evenly(Decimal(str(total)), len(rows), currency)
            labels = [f"{name} · {share:,} {currency}" for name, share in zip(labels, shares, strict=True)]
        split = {"label": f"Equal split ({len(rows)})", "value": "\n".join(labels)}
    return {**draft.display, "meta": [split, *meta]}
