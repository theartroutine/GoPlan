from datetime import UTC, date, datetime, time
from unittest.mock import patch
from uuid import UUID

from rest_framework.test import APITestCase

from expenses.models import SettlementStatus, SettlementTransfer, TripSettlement
from test_helpers import create_completed_user, create_verified_user
from trips.models import (
    InvitationStatus, MemberStatus, TimelineActivity, TimelineActivityStatus, TimelineSection,
    Trip, TripInvitation, TripMember, TripRole, TripStatus,
)
from trips.services import get_dashboard_action

URL = "/api/trips/next-action"
NOW = datetime(2026, 12, 11, 17, 5, tzinfo=UTC)
TODAY = date(2026, 12, 12)


class DashboardActionTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.me = create_completed_user("me@example.test", "me", "DAS001")
        cls.host = create_completed_user("host@example.test", "host", "DAS002")

    def setUp(self):
        self.enterContext(patch("trips.services.dashboard.timezone.now", return_value=NOW))
        self.client.force_authenticate(self.me)

    def trip(self, name, status=TripStatus.PLANNING, *, start=TODAY, zone="Asia/Ho_Chi_Minh", join=True):
        trip = Trip.objects.create(
            name=name, status=status, start_date=start, end_date=start,
            timezone=zone, created_by=self.host, destination="Coast",
        )
        if join:
            TripMember.objects.create(trip=trip, user=self.me, role=TripRole.MEMBER)
        return trip

    def action(self):
        response = self.client.get(URL)
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        return response.json()["action"]

    def test_requires_auth_and_completed_profile(self):
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(URL).status_code, 401)
        self.client.force_authenticate(create_verified_user())
        self.assertEqual(self.client.get(URL).status_code, 403)

    def test_next_instant_past_page_one_and_trip_midnight(self):
        trip = self.trip("Coast", TripStatus.ONGOING)
        day = TimelineSection.objects.create(trip=trip, section_date=TODAY)
        for minute, status in [(4, "UPCOMING"), (6, "DONE"), (7, "CANCELLED"), (10, "UPCOMING")]:
            activity = TimelineActivity.objects.create(
                trip=trip, section=day, time_mode="AT_TIME", start_time=time(0, minute), title="Pier", status=status,
            )
        later = self.trip("West", start=date(2026, 12, 11), zone="America/Los_Angeles")
        TimelineActivity.objects.create(
            trip=later, section=TimelineSection.objects.create(trip=later, section_date=later.start_date),
            time_mode="AT_TIME", start_time=time(9, 20), title="Later",
        )
        for i in range(21):
            self.trip(str(i), TripStatus.COMPLETED)
        with self.assertNumQueries(1):
            self.assertEqual(get_dashboard_action(self.me)["activity_id"], activity.pk)
        self.assertEqual(self.action(), {
            "kind": "activity", "trip_id": str(trip.pk), "trip_name": "Coast", "title": "Pier",
            "day_id": str(day.pk), "activity_id": str(activity.pk),
            "starts_at": "2026-12-11T17:10:00Z", "timezone": "Asia/Ho_Chi_Minh",
        })
        TimelineActivity.objects.update(status=TimelineActivityStatus.DONE)
        self.trip("Early start", TripStatus.ONGOING, start=date(2027, 1, 1))
        self.assertEqual(self.action()["day_id"], str(day.pk))
        day.delete()
        self.assertIsNone(self.action()["day_id"])

    def test_extra_days_cannot_supply_a_start_or_the_ongoing_day_link(self):
        for start in (date(2026, 12, 11), date(2026, 12, 13)):
            trip = self.trip("Extra day", TripStatus.ONGOING, start=start)
            day = TimelineSection.objects.create(trip=trip, section_date=TODAY)
            TimelineActivity.objects.create(
                trip=trip, section=day, title="Outside", time_mode="AT_TIME", start_time=time(0, 10),
            )
            with self.assertNumQueries(2):
                action = get_dashboard_action(self.me)
            self.assertEqual(action["kind"], "ongoing")
            self.assertIsNone(action["day_id"])
            self.assertEqual(action["trip_id"], trip.pk)

    def test_next_start_skips_current_and_closed_stops_and_respects_itinerary_order(self):
        trip = self.trip("Hoi An", TripStatus.ONGOING)
        day = TimelineSection.objects.create(trip=trip, section_date=TODAY)
        TimelineActivity.objects.create(
            trip=trip, section=day, title="A", time_mode="TIME_RANGE", start_time=time(21, 30), end_time=time(23),
        )
        for position, (start, status) in enumerate([
            (time(21, 35), "UPCOMING"), (time(22), "IN_PROGRESS"), (time(22, 5), "DONE"),
            (time(22, 10), "CANCELLED"), (time(23, 15), "UPCOMING"), (time(23, 15), "UPCOMING"),
        ]):
            TimelineActivity.objects.create(
                id=UUID(int=10 - position), trip=trip, section=day, position=position,
                title="B" if position == 4 else "Other", time_mode="AT_TIME", start_time=start, status=status,
            )
        with patch("trips.services.dashboard.timezone.now", return_value=datetime(2026, 12, 12, 14, 35, tzinfo=UTC)):
            self.assertEqual(self.action()["title"], "B")
        with patch("trips.services.dashboard.timezone.now", return_value=datetime(2026, 12, 12, 16, 15, tzinfo=UTC)):
            self.assertEqual(self.action()["kind"], "ongoing")

    def test_includes_exactly_24_hours_but_no_later(self):
        trip = self.trip("Tomorrow", start=date(2026, 12, 13))
        day = TimelineSection.objects.create(trip=trip, section_date=trip.start_date)
        stop = TimelineActivity.objects.create(
            trip=trip, section=day, title="Pier", time_mode="AT_TIME", start_time=time(0, 5),
        )
        self.assertEqual(self.action()["activity_id"], str(stop.pk))
        stop.start_time = time(0, 6)
        stop.save()
        self.assertEqual(self.action()["kind"], "planning")

    def test_nearest_plan_excludes_expired_terminal_and_inaccessible_trips(self):
        self.assertIsNone(self.action())
        self.trip("Expired", start=date(2026, 12, 11))
        self.trip("Cancelled", TripStatus.CANCELLED)
        self.trip("Private", TripStatus.ONGOING, join=False)
        nearest = self.trip("First", start=date(2026, 12, 14))
        self.trip("Later", start=date(2026, 12, 18))
        with self.assertNumQueries(5):
            self.assertEqual(get_dashboard_action(self.me)["trip_id"], nearest.pk)
        self.client.force_authenticate(self.host)
        self.assertIsNone(self.action())

    def test_only_my_pending_invitation_or_actionable_transfer_survives_departure(self):
        trip = self.trip("Private", TripStatus.ONGOING)
        TripMember.objects.filter(trip=trip).update(status=MemberStatus.REMOVED)
        self.trip("Plan")
        invitation = TripInvitation.objects.create(trip=trip, invitee=self.me, inviter=self.host)
        settlement = TripSettlement.objects.create(trip=trip, status=SettlementStatus.FINALIZED)
        transfer = SettlementTransfer.objects.create(settlement=settlement, payer=self.me, recipient=self.host, amount=10)
        self.assertEqual(self.action(), {
            "kind": "invitation", "trip_name": "Private", "invitation_id": str(invitation.pk),
        })
        invitation.status = InvitationStatus.DECLINED
        invitation.save()
        self.assertEqual(self.action(), {"kind": "send", "trip_name": "Private"})
        self.assertIsNone(get_dashboard_action(self.host))
        transfer.payer_marked_sent_at = NOW
        transfer.save()
        self.assertEqual(self.action()["kind"], "planning")
        self.assertEqual(get_dashboard_action(self.host), {"kind": "receipt", "trip_name": "Private"})
        transfer.recipient_confirmed_at = NOW
        transfer.save()
        self.assertIsNone(get_dashboard_action(self.host))
