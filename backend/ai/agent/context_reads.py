"""Trip-scoped reads for the limited agent context."""

from decimal import Decimal

from django.db.models import (
    Case, Count, F, OuterRef, Prefetch, Q, Subquery, Sum, Value, When, Window,
    prefetch_related_objects,
)
from django.db.models.functions import Coalesce, RowNumber

from ai.agent.itinerary_priority import requested_dates
from expenses.models import ExpenseContribution, ExpenseParticipant
from expenses.services import _active_settlement, _get_member_trip
from trips.models import TimelineActivityReminder, TripRole


def read_context_timeline(*, trip, limit, prompt, today):
    sections = list(
        trip.timeline_sections.order_by("section_date", "position", "created_at")
        .only("trip_id", "section_date", "position", "created_at", "label", "is_label_custom")
        .annotate(activity_count=Count("activities", filter=Q(activities__trip=trip)))
    )
    targets = requested_dates(
        prompt=prompt, start=trip.start_date, end=trip.end_date, today=today,
        available={section.section_date for section in sections},
    )
    priority_ids = [s.id for s in sections if s.section_date in targets and s.activity_count]
    activity_order = ("position", "created_at", "id")
    order = ("section__section_date", *activity_order)
    if priority_ids:
        # Give each requested day its first stop before any gets a second.
        # Unrequested stops sort last and fill the budget in canonical order.
        rank = Value(0) if len(priority_ids) == 1 else Window(
            RowNumber(), partition_by="section_id", order_by=activity_order,
        )
        priority = Case(When(section_id__in=priority_ids, then=rank))
        order = (priority.asc(nulls_last=True), *order)

    # A sliced Prefetch caps each section separately. Evaluate the global ID
    # slice once so a nested loop cannot repeat the sort for each activity.
    selected = list(
        trip.timeline_activities.filter(section__trip=trip)
        .order_by(*order)
        .values_list("id", flat=True)[:limit]
    )
    reminders = TimelineActivityReminder.objects.filter(sent_at=None).only(
        "activity_id", "offset_minutes_before", "sent_at",
    )
    activities = (
        trip.timeline_activities.filter(pk__in=selected)
        .order_by(*activity_order)
        .select_related("custom_type", "assignee_user")
        .prefetch_related(Prefetch("reminders", queryset=reminders))
    )
    prefetch_related_objects(sections, Prefetch("activities", queryset=activities))
    return sections, list(trip.timeline_custom_types.order_by("name", "created_at"))


def _participant_balances(trip):
    # Both snapshots and contributions are unique per (expense, user).
    # Joining them on expense alone would multiply shares by the payer count.
    contribution = ExpenseContribution.objects.filter(
        expense_id=OuterRef("expense_id"), user_id=OuterRef("user_id"),
    ).order_by().values("amount")
    balances = (
        ExpenseParticipant.objects.filter(expense__trip=trip)
        .values("user_id")
        .annotate(personal=Sum(Coalesce(Subquery(contribution), Decimal(0)) - F("share_amount")))
    )
    return {
        str(row["user_id"]): {
            "personal_balance": row["personal"], "balance": row["personal"], "surplus_held": Decimal(0),
        }
        for row in balances
    }


def read_context_dashboard(*, trip_id, actor, limit):
    trip, membership = _get_member_trip(trip_id, actor)
    balances = _participant_balances(trip)
    expenses = trip.expenses.annotate(paid=Sum("contributions__amount", default=0))
    # Bound the collector join before grouping contributions for display.
    order = ("-created_at", "-id")
    selected = trip.expenses.order_by(*order).values("id")[:limit]
    details = list(
        expenses.filter(pk__in=selected).select_related("collector")
        .only(
            "trip_id", "title", "description", "total_amount", "currency_code", "split_mode", "updated_at", "locked_at",
            "collector__display_name", "collector__identify_name", "collector__identify_code",
        )
        .order_by(*order)
    )
    summary = {key: Decimal(0) for key in ("total_amount", "paid_amount", "surplus_amount", "missing_amount")}

    def accumulate(total, paid, collector_id):
        surplus = max(paid - total, Decimal(0))
        missing = max(total - paid, Decimal(0))
        summary["total_amount"] += total
        summary["paid_amount"] += paid
        summary["surplus_amount"] += surplus
        summary["missing_amount"] += missing
        if surplus:
            collector = balances.setdefault(str(collector_id), {
                "personal_balance": Decimal(0), "balance": Decimal(0), "surplus_held": Decimal(0),
            })
            collector["balance"] -= surplus
            collector["surplus_held"] += surplus
        return {"paid_amount": paid, "surplus_amount": surplus, "missing_amount": missing}

    rows = [
        {"expense": e, "financials": accumulate(e.total_amount, e.paid, e.collector_id)}
        for e in details
    ]
    # Missing amounts and collector surpluses must be computed per bill before
    # summing. Stream only the three required values for the rest of the trip.
    remaining = (
        expenses.exclude(pk__in=[e.pk for e in details])
        .order_by().values_list("total_amount", "paid", "collector_id")
    )
    expense_count = len(rows)
    for values in remaining.iterator(chunk_size=256):
        expense_count += 1
        accumulate(*values)

    return {
        "trip": trip,
        "currency_code": trip.currency_code,
        "settlement": _active_settlement(trip, prefetch_transfers=True),
        "permissions": {"can_manage_expenses": membership.role == TripRole.CAPTAIN},
        "summary": summary,
        "expenses": rows,
        "expense_count": expense_count,
        "member_balances": balances,
    }
