"""One fixed booking and one movable visit for the chat journey."""

from datetime import time, timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone

from test_helpers import create_completed_user
from trips.models import TimelineActivity
from trips.services import create_trip


def seed_itinerary(index, device):
    lead = create_completed_user(f"route-{device}@example.test", "route", f"RTE{index}01")
    day = timezone.localdate(timezone=ZoneInfo("Asia/Tokyo")) + timedelta(days=2)
    trip = create_trip(
        captain=lead, name="Harbor stops", destination="Tokyo", timezone="Asia/Tokyo",
        start_date=day, end_date=day,
    )
    section = trip.timeline_sections.get()
    TimelineActivity.objects.create(
        trip=trip, section=section, title="Ferry", system_type="TRANSPORTATION",
        time_mode="TIME_RANGE", start_time=time(9), end_time=time(10),
        booking_reference="reserved",
    )
    TimelineActivity.objects.create(
        trip=trip, section=section, title="Harbor walk", system_type="SIGHTSEEING",
        time_mode="TIME_RANGE", start_time=time(9, 45), end_time=time(10, 45), position=1,
    )
