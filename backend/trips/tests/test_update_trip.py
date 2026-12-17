from datetime import date
from decimal import Decimal
from unittest.mock import patch

from rest_framework.test import APITestCase
from accounts.tokens import AccessToken
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus
from trips.services import TimelineSectionDateConflictError, TripTerminalError, update_trip


def _auth(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def _make_trip(captain):
    trip = Trip.objects.create(created_by=captain, name="Old Name", destination="Old Dest",
                               start_date="2026-06-01", end_date="2026-06-05", status=TripStatus.PLANNING)
    TripMember.objects.create(trip=trip, user=captain, role=TripRole.CAPTAIN, status=MemberStatus.ACTIVE)
    return trip


class UpdateTripTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.member  = create_completed_user("member@example.com", "member", "MEM001")
        self.trip = _make_trip(self.captain)
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)

    def _url(self):
        return f"/api/trips/{self.trip.id}"

    def test_captain_can_update_name(self):
        res = self.client.patch(self._url(), {"name": "New Name"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["trip"]["name"], "New Name")

    def test_omitted_budget_is_preserved_but_explicit_none_clears_it(self):
        update_trip(self.trip, actor=self.captain, budget_estimate=500)
        renamed = update_trip(self.trip, actor=self.captain, name="New Name")
        self.assertEqual(renamed.budget_estimate, 500)

        update_trip(self.trip, actor=self.captain, budget_estimate=None)
        self.trip.refresh_from_db()
        self.assertIsNone(self.trip.budget_estimate)
        self.assertEqual(self.trip.name, "New Name")

    def test_member_cannot_update_403(self):
        res = self.client.patch(self._url(), {"name": "Hacked"}, format="json", **_auth(self.member))
        self.assertEqual(res.status_code, 403)

    def test_update_end_before_start_400(self):
        res = self.client.patch(self._url(), {"end_date": "2026-01-01"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 400)

    def test_patch_end_date_only_rejected_when_before_existing_start(self):
        res = self.client.patch(self._url(), {"end_date": "2026-05-01"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 400)
        self.assertIn("end_date", res.data)

    def test_captain_can_update_budget(self):
        res = self.client.patch(self._url(), {"budget_estimate": "5000000.00"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["trip"]["budget_estimate"], "5000000.00")

    def test_budget_follows_the_currency_minor_unit(self):
        send = lambda body: self.client.patch(self._url(), body, format="json", **_auth(self.captain))
        Trip.objects.filter(pk=self.trip.pk).update(currency_code="VND", budget_estimate=None)
        rejected = send({"budget_estimate": "10.50"})
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("budget_estimate", rejected.data)
        self.assertEqual(send({"currency_code": "USD", "budget_estimate": "12.50"}).status_code, 200)
        # Switching back to a whole-unit currency must not keep a fractional budget.
        self.assertEqual(send({"currency_code": "VND"}).status_code, 400)
        self.assertEqual(send({"currency_code": "VND", "budget_estimate": "13"}).status_code, 200)
        # Legacy rows with a fractional budget can still change other fields.
        Trip.objects.filter(pk=self.trip.pk).update(budget_estimate=Decimal("7.25"))
        self.assertEqual(send({"name": "Renamed"}).status_code, 200)
        # Clients that echo the unchanged currency are not blocked either.
        self.assertEqual(send({"name": "Again", "currency_code": "VND"}).status_code, 200)

    def test_captain_cannot_update_negative_budget(self):
        res = self.client.patch(self._url(), {"budget_estimate": "-1.00"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 400)
        self.assertIn("budget_estimate", res.data)

    def test_captain_cannot_update_description_overview_limit(self):
        res = self.client.patch(
            self._url(),
            {"description": "x" * 181},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("description", res.data)

    def test_captain_cannot_patch_completed_trip_409(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        res = self.client.patch(self._url(), {"name": "New Name"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    def test_captain_cannot_patch_cancelled_trip_409(self):
        self.trip.status = TripStatus.CANCELLED
        self.trip.save()
        res = self.client.patch(self._url(), {"name": "New Name"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    def test_captain_can_update_timezone(self):
        res = self.client.patch(self._url(), {"timezone": "Asia/Tokyo"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.timezone, "Asia/Tokyo")

    def test_captain_update_normalizes_currency_code(self):
        res = self.client.patch(self._url(), {"currency_code": "usd"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["trip"]["currency_code"], "USD")

    def test_captain_update_rejects_unsupported_currency_code(self):
        res = self.client.patch(self._url(), {"currency_code": "ZZZ"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 400)
        self.assertIn("currency_code", res.data)

    def test_captain_update_rejects_external_cover_image_url(self):
        res = self.client.patch(
            self._url(),
            {"cover_image_url": "https://example.com/tokyo.jpg"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("cover_image_url", res.data)

    def test_captain_update_invalid_timezone_400(self):
        res = self.client.patch(self._url(), {"timezone": "Not/A_Zone"}, format="json", **_auth(self.captain))
        self.assertEqual(res.status_code, 400)
        self.assertEqual(
            res.data,
            {"detail": "Invalid trip timezone.", "error_code": "INVALID_TIMEZONE"},
        )

    @patch("trips.views.update_trip")
    def test_captain_update_maps_timeline_date_conflict_to_409(self, mock_update_trip):
        mock_update_trip.side_effect = TimelineSectionDateConflictError(
            "This date already has a timeline day."
        )

        res = self.client.patch(
            self._url(),
            {"start_date": "2026-06-02"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "SECTION_DATE_CONFLICT")

    @patch("trips.views.update_trip")
    def test_captain_update_maps_terminal_race_to_409(self, mock_update_trip):
        mock_update_trip.side_effect = TripTerminalError(
            "This trip is in a terminal state. No further changes are allowed."
        )

        res = self.client.patch(
            self._url(),
            {"name": "New Name"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    def test_trip_detail_response_includes_timezone(self):
        res = self.client.get(self._url(), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertIn("timezone", res.data["trip"])

    def test_captain_can_update_destination_provider_fields(self):
        res = self.client.patch(
            self._url(),
            {
                "destination": "Tokyo, Japan",
                "destination_provider": "here",
                "destination_provider_id": "here:cm:namedplace:tokyo",
                "destination_lat": "35.689487",
                "destination_lng": "139.691706",
                "destination_country_code": "JP",
                "cover_image_url": "/media/trip-covers/tokyo.jpg",
            },
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["trip"]["destination_provider"], "here")
        self.assertEqual(res.data["trip"]["destination_provider_id"], "here:cm:namedplace:tokyo")
        self.assertEqual(res.data["trip"]["destination_country_code"], "JP")
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.destination_provider, "here")
        self.assertEqual(self.trip.destination_provider_id, "here:cm:namedplace:tokyo")
        self.assertEqual(self.trip.destination_country_code, "JP")
        self.assertAlmostEqual(float(self.trip.destination_lat), 35.689487, places=5)
        self.assertAlmostEqual(float(self.trip.destination_lng), 139.691706, places=5)
        self.assertEqual(self.trip.cover_image_url, "/media/trip-covers/tokyo.jpg")


class UpdateTripDateInterleavingTests(APITestCase):
    """Partial date edits are checked against the locked row, not the view's earlier read."""

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.trip = Trip.objects.create(
            created_by=self.captain, name="Trip", destination="Dest",
            start_date="2026-12-01", end_date="2026-12-10", status=TripStatus.PLANNING,
        )
        TripMember.objects.create(trip=self.trip, user=self.captain, role=TripRole.CAPTAIN, status=MemberStatus.ACTIVE)

    def _patch_after_other_edit(self, payload, **other_edit):
        # The view has already validated ``payload`` against Dec 1 to 10. Another
        # request commits ``other_edit`` before this one takes the trip lock.
        def interleaved(trip, **kwargs):
            update_trip(trip, actor=self.captain, **other_edit)
            return update_trip(trip, **kwargs)

        with patch("trips.views.update_trip", side_effect=interleaved):
            return self.client.patch(
                f"/api/trips/{self.trip.id}", payload, format="json", **_auth(self.captain),
            )

    def _assert_dates(self, start, end):
        self.trip.refresh_from_db()
        self.assertEqual((str(self.trip.start_date), str(self.trip.end_date)), (start, end))

    def test_end_date_rejected_after_concurrent_start_change(self):
        res = self._patch_after_other_edit({"end_date": "2026-12-05"}, start_date=date(2026, 12, 8))

        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data, {"end_date": ["end_date must be on or after start_date."]})
        self._assert_dates("2026-12-08", "2026-12-10")

    def test_start_date_rejected_after_concurrent_end_change(self):
        res = self._patch_after_other_edit({"start_date": "2026-12-08"}, end_date=date(2026, 12, 5))

        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data, {"end_date": ["end_date must be on or after start_date."]})
        self._assert_dates("2026-12-01", "2026-12-05")

    def test_single_date_still_saves_when_combined_range_is_valid(self):
        res = self._patch_after_other_edit({"end_date": "2026-12-09"}, start_date=date(2026, 12, 8))

        self.assertEqual(res.status_code, 200)
        self._assert_dates("2026-12-08", "2026-12-09")

    def test_full_pair_replaces_concurrent_date_change(self):
        res = self._patch_after_other_edit(
            {"start_date": "2026-12-02", "end_date": "2026-12-04"}, start_date=date(2026, 12, 8),
        )

        self.assertEqual(res.status_code, 200)
        self._assert_dates("2026-12-02", "2026-12-04")
