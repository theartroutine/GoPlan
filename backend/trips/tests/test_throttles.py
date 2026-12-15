from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus


class TripThrottleTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.captain = create_completed_user("throttle-captain@example.com", "throttlecaptain", "THR001")
        start = timezone.localdate() + timedelta(days=30)
        self.dates = {"start_date": str(start), "end_date": str(start + timedelta(days=3))}
        self.trip = Trip.objects.create(
            created_by=self.captain, name="Throttle Trip", destination="Hue",
            status=TripStatus.PLANNING, **self.dates,
        )
        TripMember.objects.create(trip=self.trip, user=self.captain, role=TripRole.CAPTAIN, status=MemberStatus.ACTIVE)
        self.client.force_authenticate(self.captain)

    def limit(self, *scopes):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, **{scope: "1/hour" for scope in scopes}}
        return patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates)

    def test_detail_reads_do_not_spend_the_update_budget(self):
        detail = f"/api/trips/{self.trip.id}"
        with self.limit("trips_detail", "trips_update"):
            self.assertEqual(self.client.get(detail).status_code, 200)
            self.assertEqual(self.client.get(detail).status_code, 429)
            self.assertEqual(self.client.patch(detail, {"name": "Renamed"}, format="json").status_code, 200)
            self.assertEqual(self.client.patch(detail, {"name": "Again"}, format="json").status_code, 429)

    def test_list_reads_do_not_spend_the_create_budget(self):
        payload = {"name": "New Trip", "destination": "Hoi An", **self.dates}
        with self.limit("trips_list", "trips_create"):
            self.assertEqual(self.client.get("/api/trips/").status_code, 200)
            self.assertEqual(self.client.get("/api/trips/").status_code, 429)
            self.assertEqual(self.client.post("/api/trips/", payload, format="json").status_code, 201)
            self.assertEqual(self.client.post("/api/trips/", payload, format="json").status_code, 429)
