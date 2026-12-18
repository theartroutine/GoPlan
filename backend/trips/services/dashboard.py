from datetime import timedelta

from django.db.models import Case, DateField, DateTimeField, F, Func, OuterRef, Q, Value, When
from django.db.models.functions import Greatest
from django.utils import timezone

from trips.models import (
    InvitationStatus,
    MemberStatus,
    TimelineActivity,
    TimelineActivityStatus,
    TimelineActivityTimeMode,
    TimelineSection,
    Trip,
    TripInvitation,
    TripStatus,
)

OPEN_STATUSES = (TripStatus.ONGOING, TripStatus.PLANNING)


def _next_activity(trips, now):
    # PostgreSQL timezone(zone, date + time) compares instants across destinations.
    starts_at = Func(
        "trip__timezone", F("section__section_date") + F("start_time"),
        function="timezone", output_field=DateTimeField(),
    )
    return (
        TimelineActivity.objects.filter(
            trip__in=trips,
            section__trip_id=F("trip_id"),
            section__section_date__gte=F("trip__start_date"),
            section__section_date__lte=F("trip__end_date"),
            status=TimelineActivityStatus.UPCOMING,
            time_mode__in=(TimelineActivityTimeMode.AT_TIME, TimelineActivityTimeMode.TIME_RANGE),
            start_time__isnull=False,
            # Include both sides of the date line before applying the exact 24-hour window.
            section__section_date__range=(now.date() - timedelta(days=1), now.date() + timedelta(days=2)),
        )
        .annotate(starts_at=starts_at)
        .filter(starts_at__gt=now, starts_at__lte=now + timedelta(days=1))
        .order_by("starts_at", "position", "id")
        .values(
            "trip_id", "title", "starts_at",
            trip_name=F("trip__name"), timezone=F("trip__timezone"),
            activity_id=F("id"), day_id=F("section_id"),
        )
        .first()
    )


def _next_payment(user):
    # Import here because expenses also consumes the public trip services.
    from expenses.services import list_my_payments

    # Departed parties retain personal transfers, never a link back into the trip.
    return (
        list_my_payments(actor=user)
        .filter(
            Q(payer=user, payer_marked_sent_at__isnull=True) |
            Q(recipient=user, payer_marked_sent_at__isnull=False),
            recipient_confirmed_at__isnull=True,
        )
        .values("payer_id", trip_name=F("settlement__trip__name"))
        .first()
    )


def get_dashboard_action(user):
    """Return one read-only destination, independent of list filters and cursors."""
    now = timezone.now()
    # Cast the trip's wall clock to a date before Django can apply the server zone.
    today = Func(
        "timezone", Value(now), function="timezone",
        template="%(function)s(%(expressions)s)::date", output_field=DateField(),
    )
    trips = Trip.objects.filter(
        memberships__user=user, memberships__status=MemberStatus.ACTIVE, status__in=OPEN_STATUSES,
    ).alias(today=today)

    activity = _next_activity(trips, now)
    if activity:
        return {"kind": "activity", **activity}

    day = TimelineSection.objects.filter(
        trip_id=OuterRef("pk"), section_date=OuterRef("today"),
        section_date__gte=OuterRef("start_date"), section_date__lte=OuterRef("end_date"),
    )
    current_first = Case(When(start_date__lte=F("today"), end_date__gte=F("today"), then=0), default=1)
    ongoing = (
        trips.filter(status=TripStatus.ONGOING)
        .order_by(current_first, "-start_date", "id")
        .values(trip_id=F("id"), trip_name=F("name"), day_id=day.values("id")[:1])
        .first()
    )
    if ongoing:
        return {"kind": "ongoing", **ongoing}

    invitation = (
        TripInvitation.objects.filter(invitee=user, status=InvitationStatus.PENDING, trip__status__in=OPEN_STATUSES)
        .exclude(trip__in=trips)
        .order_by("-created_at", "id")
        .values(invitation_id=F("id"), trip_name=F("trip__name"))
        .first()
    )
    if invitation:
        return {"kind": "invitation", **invitation}

    payment = _next_payment(user)
    if payment:
        kind = "send" if payment["payer_id"] == user.pk else "receipt"
        return {"kind": kind, "trip_name": payment["trip_name"]}

    planning = (
        trips.filter(status=TripStatus.PLANNING, end_date__gte=F("today"))
        .order_by(Greatest("start_date", "today"), "end_date", "id")
        .values("start_date", trip_id=F("id"), trip_name=F("name"))
        .first()
    )
    return {"kind": "planning", **planning} if planning else None
