"""Trip-scoped reads for the limited agent context."""

from django.db.models import Case, Count, Prefetch, Q, Value, When, Window, prefetch_related_objects
from django.db.models.functions import RowNumber

from ai.agent.itinerary_priority import requested_dates
from expenses.services import (
    expense_dashboard_summary, expense_rows, get_expense_dashboard_access, list_dashboard_expenses,
)
from trips.models import TimelineActivityReminder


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


def read_context_dashboard(*, trip_id, actor, limit):
    """The expense dashboard summary with the newest `limit` list rows.

    Totals, balances and settlement come from the same read as the dashboard,
    so the agent and the expenses tab always agree.
    """
    trip, membership = get_expense_dashboard_access(trip_id=trip_id, actor=actor)
    dashboard = expense_dashboard_summary(trip, membership)
    dashboard["expenses"] = expense_rows(list_dashboard_expenses(trip)[:limit])
    return dashboard
