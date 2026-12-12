from datetime import date

from friends.models import Friendship
from test_helpers import create_completed_user
from trips.models import Trip, TripMember, TripRole


def seed_checklist(index, device):
    lead, member = [
        create_completed_user(
            f"tasks-{role}-{device}@example.test", role, f"TSK{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Mia Lin"), ("member", "Sam Green")])
    ]
    low, high = sorted([lead, member], key=lambda user: user.pk)
    Friendship.objects.create(user_low=low, user_high=high)
    # Deliberately omit starter days to cover the empty itinerary.
    trip = Trip.objects.create(
        created_by=lead, name="Forest camp", destination="Da Lat", start_date=date.today(), end_date=date.today(),
    )
    TripMember.objects.create(trip=trip, user=lead, role=TripRole.CAPTAIN)
    TripMember.objects.create(trip=trip, user=member, role=TripRole.MEMBER)
