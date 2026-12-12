from datetime import date, timedelta

from test_helpers import create_completed_user
from trips.models import TripMember, TripRole
from trips.services import create_trip


def seed_proposal_trip(index, device):
    users = [
        create_completed_user(
            f"proposal-{role}-{device}@example.test", role, f"PRO{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([
            ("lead", "Jo Kim"), ("payer", "Ari Park"), ("rider", "Robin Lee"), ("other", "Dana Day"),
        ])
    ]
    day = date.today() + timedelta(days=10)
    trip = create_trip(
        captain=users[0], name="Harbor weekend", destination="Da Nang", start_date=day, end_date=day,
    )
    for user in users[1:]:
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)
