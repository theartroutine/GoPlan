from __future__ import annotations

from django.db.models import (
    Count,
    Prefetch,
    Q,
    Subquery,
)

from trips.models import MemberStatus, Trip, TripMember

from .access import _get_visible_trip_membership


def get_user_trips(user, *, q: str = "", status: str = ""):
    """Return matching trips where the user has an ACTIVE membership."""
    viewer_memberships = TripMember.objects.filter(status=MemberStatus.ACTIVE, user=user)
    trips = Trip.objects.filter(id__in=Subquery(viewer_memberships.values("trip_id")))
    if status:
        trips = trips.filter(status=status)
    if q:
        trips = trips.filter(Q(name__icontains=q) | Q(destination__icontains=q))
    return (
        # Only the viewer's own row, so large rosters stay in the database.
        trips.prefetch_related(Prefetch("memberships", queryset=viewer_memberships, to_attr="viewer_memberships"))
        .annotate(active_member_count=Count(
            "memberships",
            filter=Q(memberships__status=MemberStatus.ACTIVE),
            distinct=True,
        ))
        .order_by("-created_at", "-id")
        .distinct()
    )


def get_trip_detail(trip_id, requesting_user):
    """Return (trip, my_membership) or raise 404/403."""
    return _get_visible_trip_membership(trip_id, requesting_user)


def get_trip_timeline(trip: Trip):
    """Return ordered timeline sections with prefetched activities for read-only rendering."""
    sections_qs = (
        trip.timeline_sections
        .all()
        .order_by("section_date", "position", "created_at")
        .prefetch_related(
            Prefetch(
                "activities",
                queryset=(
                    trip.timeline_activities.model.objects
                    .order_by("position", "created_at")
                    .select_related("custom_type", "assignee_user")
                    .prefetch_related("reminders")
                ),
            )
        )
    )
    custom_types = trip.timeline_custom_types.all().order_by("name", "created_at")
    return list(sections_qs), list(custom_types)
