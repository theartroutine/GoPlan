"""Deterministic inputs for the web clients' HTTP contract tests."""

from datetime import date

from test_helpers import create_completed_user
from trips.models import TripMember, TripRole, TripStatus
from trips.services import create_trip


def seed_web_contracts():
    captain, member, other = [
        create_completed_user(
            f"contract-{role}@example.test", role, f"API00{i}", display_name=role.title(),
        )
        for i, role in enumerate(("captain", "member", "other"))
    ]

    def trip(name):
        return create_trip(
            captain=captain, name=name, destination="Hanoi", currency_code="USD",
            start_date=date(2030, 1, 1), end_date=date(2030, 1, 2),
        )

    # Cross the 20-row cursor boundary. Both filters must exclude newer rows.
    for index in range(21):
        trip(f"Lake & Hill {index}")
    cancelled = trip("Lake & Hill cancelled")
    cancelled.status = TripStatus.CANCELLED
    cancelled.save(update_fields=["status"])

    trip("Private invitation")
    trip("Chat history")
    for name in ("Group split", "Settlement", "Member proposal"):
        group = trip(name)
        for user in (member, other):
            TripMember.objects.create(trip=group, user=user, role=TripRole.MEMBER)
