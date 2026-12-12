from datetime import date

from test_helpers import create_completed_user
from trips.models import TripMember, TripRole
from trips.services import create_trip


def seed_poll_trip(index, device):
    captain, member, _ = [
        create_completed_user(f"poll-{role}-{device}@example.test", role, f"VOT{index}{i}0")
        for i, role in enumerate(("lead", "voter", "outside"))
    ]
    trip = create_trip(
        captain=captain, name="Forest weekend", destination="Da Lat",
        start_date=date.today(), end_date=date.today(),
    )
    TripMember.objects.create(trip=trip, user=member, role=TripRole.MEMBER)
