from __future__ import annotations

from functools import partial
from urllib.parse import urlsplit

from django.db import connection
from django.db.models.signals import post_init
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from test_helpers import auth_headers as _auth, create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, Trip, TripInvitation, TripMember, TripRole, TripStatus
from trips.services import get_user_trips, leave_trip, transfer_captaincy

LIST_URL = "/api/trips/"


_make_trip_with_captain = partial(create_trip_with_captain, destination="Đà Lạt")


class TripListTests(APITestCase):

    def setUp(self):
        self.alice = create_completed_user("alice@example.com", "alice", "ALI001")
        self.bob = create_completed_user("bob@example.com", "bob", "BOB001")

    def test_list_only_my_trips_200(self):
        _make_trip_with_captain(self.alice, name="Alice Trip")
        _make_trip_with_captain(self.bob, name="Bob Trip")
        response = self.client.get(LIST_URL, **_auth(self.alice))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("count", response.data)
        self.assertIn("next", response.data)
        self.assertIn("previous", response.data)
        names = [t["name"] for t in response.data["results"]]
        self.assertIn("Alice Trip", names)
        self.assertNotIn("Bob Trip", names)

    def test_list_includes_cancelled_trips(self):
        _make_trip_with_captain(self.alice, name="Cancelled Trip", status=TripStatus.CANCELLED)
        response = self.client.get(LIST_URL, **_auth(self.alice))
        self.assertEqual(response.status_code, 200)
        names = [t["name"] for t in response.data["results"]]
        self.assertIn("Cancelled Trip", names)

    def test_list_response_has_my_role(self):
        _make_trip_with_captain(self.alice)
        response = self.client.get(LIST_URL, **_auth(self.alice))
        self.assertEqual(response.data["results"][0]["my_role"], TripRole.CAPTAIN)

    def test_list_member_count_uses_active_members(self):
        trip = _make_trip_with_captain(self.alice)
        TripMember.objects.create(
            trip=trip,
            user=self.bob,
            role=TripRole.MEMBER,
            status=MemberStatus.ACTIVE,
        )
        response = self.client.get(LIST_URL, **_auth(self.alice))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["results"][0]["member_count"], 2)

    def test_list_requires_auth_401(self):
        response = self.client.get(LIST_URL)
        self.assertEqual(response.status_code, 401)

    def test_member_counts_do_not_group_or_deduplicate_the_outer_page(self):
        solo = _make_trip_with_captain(self.alice, name="Solo")
        shared = _make_trip_with_captain(self.bob, name="Shared")
        for status in (MemberStatus.REMOVED, MemberStatus.ACTIVE):
            TripMember.objects.create(trip=shared, user=self.alice, role=TripRole.MEMBER, status=status)

        page = get_user_trips(self.alice)[:2]
        # Either operation can force PostgreSQL to count every roster before LIMIT.
        self.assertIsNone(page.query.group_by)
        self.assertFalse(page.query.distinct)
        with self.assertNumQueries(2):
            counts = {trip.pk: trip.active_member_count for trip in page}
        self.assertEqual(counts, {solo.pk: 1, shared.pk: 2})

    def test_filters_find_page_three_trip_before_pagination(self):
        oldest = _make_trip_with_captain(
            self.alice, name="Hidden Lagoon", destination="Porto & Sintra", status=TripStatus.COMPLETED,
        )
        for i in range(40):
            _make_trip_with_captain(self.alice, name=f"Coastal trip {i}")

        auth = _auth(self.alice)
        page = self.client.get(LIST_URL, **auth).data
        for _ in range(2):
            self.assertEqual(len(page["results"]), 20)
            page = self.client.get(LIST_URL + "?" + urlsplit(page["next"]).query, **auth).data
        self.assertEqual([row["id"] for row in page["results"]], [str(oldest.id)])
        self.assertIsNone(page["next"])

        for filters in (
            {"q": "  LaGOOn  "},
            {"status": TripStatus.COMPLETED},
            {"q": "porto &", "status": TripStatus.COMPLETED},
        ):
            with self.subTest(filters=filters):
                data = self.client.get(LIST_URL, filters, **auth).data
                self.assertEqual([row["id"] for row in data["results"]], [str(oldest.id)])
                self.assertIsNone(data["next"])
        data = self.client.get(LIST_URL, {"q": "lagoon", "status": TripStatus.PLANNING}, **auth).data
        self.assertEqual(data["results"], [])

    def test_filtered_pages_are_stable_when_timestamps_match(self):
        trips = [_make_trip_with_captain(self.alice, name=f"Lake {i}") for i in range(41)]
        Trip.objects.update(created_at=trips[0].created_at)
        _make_trip_with_captain(self.alice, name="Lake", status=TripStatus.CANCELLED)
        _make_trip_with_captain(self.alice, name="Mountain")
        auth = _auth(self.alice)
        page = self.client.get(LIST_URL, {"status": "PLANNING", "q": "Lake"}, **auth).data
        ids = []
        for size in (20, 20, 1):
            self.assertEqual(len(page["results"]), size)
            ids.extend(row["id"] for row in page["results"])
            if page["next"]:
                page = self.client.get(LIST_URL + "?" + urlsplit(page["next"]).query, **auth).data
        self.assertIsNone(page["next"])
        self.assertEqual(ids, sorted((str(trip.id) for trip in trips), reverse=True))

    def test_search_only_returns_active_memberships(self):
        invited = _make_trip_with_captain(self.bob)
        TripInvitation.objects.create(trip=invited, inviter=self.bob, invitee=self.alice)
        for status in (MemberStatus.LEFT, MemberStatus.REMOVED, MemberStatus.ACTIVE):
            trip = _make_trip_with_captain(self.bob)
            TripMember.objects.create(trip=trip, user=self.alice, role=TripRole.MEMBER, status=status)
        data = self.client.get(LIST_URL, {"q": "Trip", "status": "PLANNING"}, **_auth(self.alice)).data
        self.assertEqual([row["id"] for row in data["results"]], [str(trip.id)])
        self.assertEqual(data["results"][0]["my_role"], TripRole.MEMBER)

    def test_role_follows_the_current_membership(self):
        trip = _make_trip_with_captain(self.alice)
        TripMember.objects.create(trip=trip, user=self.bob, role=TripRole.MEMBER)

        def transfer(sender, receiver):
            trip.refresh_from_db()
            active = trip.memberships.filter(status=MemberStatus.ACTIVE)
            transfer_captaincy(
                trip.id, sender,
                captain_membership_id=active.get(user=sender).pk,
                target_membership_id=active.get(user=receiver).pk,
                trip_updated_at=trip.updated_at,
            )

        def listed(user):
            rows = self.client.get(LIST_URL, **_auth(user)).data["results"]
            return [(row["my_role"], row["member_count"]) for row in rows]

        transfer(self.alice, self.bob)
        self.assertEqual(listed(self.alice), [(TripRole.MEMBER, 2)])
        self.assertEqual(listed(self.bob), [(TripRole.CAPTAIN, 2)])

        leave_trip(trip.id, self.alice)
        self.assertEqual(listed(self.alice), [])
        self.assertEqual(listed(self.bob), [(TripRole.CAPTAIN, 1)])

        # Rejoining adds a row. The old one stays LEFT as MEMBER.
        TripMember.objects.create(trip=trip, user=self.alice, role=TripRole.MEMBER)
        transfer(self.bob, self.alice)
        self.assertEqual(listed(self.alice), [(TripRole.CAPTAIN, 2)])
        self.assertEqual(listed(self.bob), [(TripRole.MEMBER, 2)])

    def test_other_members_are_counted_without_being_loaded(self):
        carol = create_completed_user("carol@example.com", "carol", "CAR001")
        for i in range(3):
            trip = _make_trip_with_captain(self.bob, name=f"Trip {i}")
            for user in (self.alice, carol):
                TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)
        auth = _auth(self.alice)
        loaded = []

        def record(instance, **kwargs):
            loaded.append(instance.user_id)

        post_init.connect(record, sender=TripMember)
        self.addCleanup(post_init.disconnect, record, sender=TripMember)
        with CaptureQueriesContext(connection) as queries:
            rows = self.client.get(LIST_URL, **auth).data["results"]
        self.assertEqual([(row["my_role"], row["member_count"]) for row in rows], [(TripRole.MEMBER, 3)] * 3)
        self.assertLessEqual(len(queries), 3)
        self.assertLessEqual(len(loaded), 3)
        self.assertLessEqual(set(loaded), {self.alice.pk})

    def test_invalid_status_is_rejected(self):
        response = self.client.get(LIST_URL, {"status": "UNKNOWN"}, **_auth(self.alice))
        self.assertEqual(response.status_code, 400)
