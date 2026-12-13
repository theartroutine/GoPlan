from datetime import date

from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip


def seed_receipt_trip(index, device):
    users = [
        create_completed_user(
            f"scan-{role}-{device}@example.test", role, f"SCN{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([
            ("lead", "Bo Hill"), ("payer", "Cam Bay"), ("next", "May Lake"),
            ("guest", "Jun Sea"), ("other", "Sky Brook"),
        ])
    ]
    trip = create_trip(
        captain=users[0], name="Coastal lunch", destination="Hue", start_date=date.today(), end_date=date.today(),
    )
    for user in users[1:]:
        trip.memberships.create(user=user, role=TripRole.MEMBER)
