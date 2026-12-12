from datetime import date, timedelta

from test_helpers import create_completed_user
from trips.models import TripMember, TripRole
from trips.services import create_trip


def seed_expense_group(index, device):
    travelers = [
        create_completed_user(
            f"taxi{i}-{device}@example.test", f"taxi{i}", f"CAB{index}{i}0", display_name=name,
        )
        for i, name in enumerate(["Kai West", "Mai Lake", "An Hill", "Sam Bay", "Kim Lee", "Jo Park"])
    ]
    day = date.today() + timedelta(days=7)
    trip = create_trip(captain=travelers[0], name="Taxi weekend", destination="Hue",
                       start_date=day, end_date=day)
    for user in travelers[1:]:
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)

    museum = create_trip(captain=travelers[4], name="Museum weekend", destination="Hue",
                         start_date=day, end_date=day, currency_code="USD")
    TripMember.objects.create(trip=museum, user=travelers[5], role=TripRole.MEMBER)
