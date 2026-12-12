from datetime import date

from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip


def seed_captaincy(index, device):
    lead, next_lead, rider = [
        create_completed_user(
            f"handoff-{role}-{device}@example.test", role, f"HOF{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([
            ("lead", "Mika Lin"), ("next", "Casey Park"), ("rider", "Rowan Ng"),
        ])
    ]
    for name in ("Solo lake", "Coast weekend"):
        trip = create_trip(
            captain=lead, name=name, destination="Da Nang",
            start_date=date.today(), end_date=date.today(),
        )
        if name == "Coast weekend":
            for user in (next_lead, rider):
                trip.memberships.create(user=user, role=TripRole.MEMBER)
