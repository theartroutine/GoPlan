from datetime import date

from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip


def seed_budget(index, device):
    lead, member = [
        create_completed_user(
            f"budget-{role}-{device}@example.test", role, f"BDG{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Minh Lake"), ("member", "Sam West")])
    ]
    trip = create_trip(
        captain=lead, name="City break", destination="Hanoi", currency_code="USD",
        start_date=date.today(), end_date=date.today(),
    )
    trip.memberships.create(user=member, role=TripRole.MEMBER)
