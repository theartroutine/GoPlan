"""Trip-local dates for the UTC browser's Today journey."""

from datetime import date, time

from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripMember, TripRole
from trips.services import create_trip, start_trip


def seed_today(index, device):
    lead, member = [
        create_completed_user(
            f"today-{role}-{device}@example.test", role, f"DAY{index}{i}0", display_name=name,
        )
        for i, (role, name) in enumerate([("lead", "Alex Lake"), ("member", "Sam Hill")])
    ]
    trip = create_trip(
        captain=lead, name="Kyoto mornings", destination="Kyoto", timezone="Asia/Tokyo",
        start_date=date(2030, 6, 1), end_date=date(2030, 6, 2),
    )
    TripMember.objects.create(trip=trip, user=member, role=TripRole.MEMBER)
    start_trip(trip.id, lead)
    day = trip.timeline_sections.get(section_date=trip.end_date)
    TimelineActivity.objects.create(
        trip=trip, section=day, title="Breakfast", time_mode="TIME_RANGE",
        start_time=time(7), end_time=time(8), assignee_scope="USER", assignee_user=member,
        location_mode="STRUCTURED", place_provider="HERE", place_provider_id="kyoto-station",
        place_title="Kyoto Station", meeting_point="North gate",
    )
    TimelineActivity.objects.create(
        trip=trip, section=day, title="Train to Nara", time_mode="AT_TIME", start_time=time(8, 15),
        assignee_scope="USER", assignee_user=lead,
    )
    for position in range(12):
        TimelineActivity.objects.create(
            trip=trip, section=day, time_mode="FLEXIBLE", position=position,
            title=f"Optional stop {position + 1} " + "K" * 90,
        )
