"""A traveler watches My Trips while a captain changes who has access."""

from datetime import date, timedelta
from decimal import Decimal

from test_helpers import create_completed_user
from trips.models import TripMember, TripRole
from trips.services import create_trip, remove_member


def seed_dashboard_access(index, device):
    lead, traveler = [
        create_completed_user(
            f"access-{role}-{device}@example.test", role, f"ACC{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Alex Lake"), ("traveler", "Sam Hill")])
    ]
    today = date.today()

    def share(name, destination, start, **fields):
        trip = create_trip(captain=lead, name=name, destination=destination,
                           start_date=start, end_date=start, **fields)
        TripMember.objects.create(trip=trip, user=traveler, role=TripRole.MEMBER)
        return trip

    # Newest trips come first, so the rejoined trip lands on the second page.
    market = share("Quay market", "Hue", today + timedelta(days=60))
    remove_member(market.pk, traveler.pk, lead)
    TripMember.objects.create(trip=market, user=traveler, role=TripRole.MEMBER)
    for number in range(19):
        create_trip(captain=traveler, name=f"Quay walk {number}", destination="Da Lat",
                    start_date=today + timedelta(days=90), end_date=today + timedelta(days=90))
    share("Quay boats", "Can Tho", today)
    share("Quay lanterns", "Hoi An", today + timedelta(days=30), budget_estimate=Decimal("5000000"))
