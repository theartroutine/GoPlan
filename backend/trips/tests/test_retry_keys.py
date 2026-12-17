"""Retry keys on trip create, start, invitations and timeline activity create (#272)."""
from __future__ import annotations

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient, APITestCase

from accounts.tokens import AccessToken
from friends.models import Friendship
from test_helpers import create_completed_user
from trips.models import (
    InvitationStatus,
    TimelineActivity,
    TimelineSection,
    Trip,
    TripInvitation,
    TripMember,
    TripRole,
    TripStatus,
)
from trips.services import create_trip, transfer_captaincy
from trips.services import lifecycle
from trips.tests.timeline_helpers import make_trip_with_timeline

User = get_user_model()


def _auth(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def _trip_payload(**overrides):
    payload = {
        "name": "Lake weekend",
        "destination": "Da Lat",
        "start_date": "2026-06-01",
        "end_date": "2026-06-03",
        "currency_code": "VND",
        "budget_estimate": "1500000.00",
        "destination_lat": "11.940400",
    }
    payload.update(overrides)
    return payload


def _befriend(a, b):
    low, high = (a, b) if str(a.pk) < str(b.pk) else (b, a)
    Friendship.objects.create(user_low=low, user_high=high)


class CreateTripRetryTests(APITestCase):
    url = "/api/trips/"

    def setUp(self):
        self.captain = create_completed_user("retry-cap@example.com", "retrycap", "RCP001")
        self.other = create_completed_user("retry-other@example.com", "retryother", "ROT001")

    def _post(self, user, payload):
        return self.client.post(self.url, payload, format="json", **_auth(user))

    def test_same_key_returns_the_first_trip(self):
        payload = _trip_payload(request_id=str(uuid.uuid4()))
        first = self._post(self.captain, payload)
        second = self._post(self.captain, payload)

        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.data["trip"], first.data["trip"])
        self.assertEqual(Trip.objects.filter(created_by=self.captain).count(), 1)
        self.assertEqual(TripMember.objects.filter(user=self.captain).count(), 1)

    def test_same_key_with_a_different_payload_is_a_conflict(self):
        key = str(uuid.uuid4())
        self.assertEqual(self._post(self.captain, _trip_payload(request_id=key)).status_code, 201)

        res = self._post(self.captain, _trip_payload(request_id=key, name="Other name"))

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "REQUEST_ALREADY_PROCESSED")
        self.assertEqual(Trip.objects.filter(created_by=self.captain).count(), 1)

    def test_replay_checks_the_original_request_not_later_edits(self):
        key = str(uuid.uuid4())
        first = self._post(self.captain, _trip_payload(request_id=key))
        Trip.objects.filter(pk=first.data["trip"]["id"]).update(name="Renamed")

        original = self._post(self.captain, _trip_payload(request_id=key))
        renamed = self._post(self.captain, _trip_payload(request_id=key, name="Renamed"))

        self.assertEqual(original.status_code, 201)
        self.assertEqual(original.data["trip"]["id"], first.data["trip"]["id"])
        self.assertEqual(original.data["trip"]["name"], "Renamed")
        self.assertEqual(renamed.status_code, 409)

    def test_key_is_scoped_to_the_creator(self):
        payload = _trip_payload(request_id=str(uuid.uuid4()))
        mine = self._post(self.captain, payload)
        theirs = self._post(self.other, payload)

        self.assertEqual(theirs.status_code, 201)
        self.assertNotEqual(theirs.data["trip"]["id"], mine.data["trip"]["id"])

    def test_without_a_key_each_call_creates_a_trip(self):
        self._post(self.captain, _trip_payload())
        self._post(self.captain, _trip_payload())

        self.assertEqual(Trip.objects.filter(created_by=self.captain).count(), 2)

    def test_replay_requires_the_creator_to_still_be_a_member(self):
        key = uuid.uuid4()
        payload = _trip_payload(request_id=str(key))
        trip_id = self._post(self.captain, payload).data["trip"]["id"]
        TripMember.objects.filter(trip_id=trip_id, user=self.captain).update(status="LEFT")

        res = self._post(self.captain, payload)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "REQUEST_ALREADY_PROCESSED")

    def test_insert_race_replays_after_the_unique_constraint(self):
        # Simulate a concurrent retry that committed after this call's first lookup.
        key = uuid.uuid4()
        first = create_trip(captain=self.captain, name="Race", destination="Hue",
                            start_date=date(2026, 6, 1), end_date=date(2026, 6, 2), request_id=key)
        real = lifecycle._replay_created_trip
        calls = []

        def miss_first(*args):
            calls.append(args)
            return None if len(calls) == 1 else real(*args)

        with patch.object(lifecycle, "_replay_created_trip", side_effect=miss_first):
            again = create_trip(captain=self.captain, name="Race", destination="Hue",
                                start_date=date(2026, 6, 1), end_date=date(2026, 6, 2), request_id=key)

        self.assertEqual(len(calls), 2)
        self.assertEqual(again.pk, first.pk)
        self.assertEqual(Trip.objects.filter(created_by=self.captain).count(), 1)


class CreateTripRaceTests(TransactionTestCase):
    def test_concurrent_retries_create_one_trip(self):
        captain = create_completed_user("race-cap@example.com", "racecap", "RAC001")
        payload = _trip_payload(request_id=str(uuid.uuid4()))
        barrier = Barrier(2, timeout=10)

        def post(_):
            try:
                client = APIClient()
                client.force_authenticate(captain)
                barrier.wait()
                res = client.post("/api/trips/", payload, format="json")
                return res.status_code, res.data["trip"]["id"]
            finally:
                connections.close_all()

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(post, range(2)))

        self.assertEqual([code for code, _ in results], [201, 201])
        self.assertEqual(results[0][1], results[1][1])
        self.assertEqual(Trip.objects.filter(created_by=captain).count(), 1)
        self.assertEqual(TripMember.objects.filter(user=captain).count(), 1)

    def test_blocked_insert_replays_the_committed_trip(self):
        # The first insert holds its row uncommitted while the second call misses the
        # lookup, blocks on the unique index and then replays through IntegrityError.
        captain = create_completed_user("block-cap@example.com", "blockcap", "BLK001")
        key = uuid.uuid4()
        release = threading.Event()
        seeded = threading.Event()
        real_seed = lifecycle.seed_starter_timeline_days

        def slow_seed(trip):
            real_seed(trip)
            if not seeded.is_set():
                seeded.set()
                release.wait(timeout=10)

        def create(_):
            try:
                return create_trip(captain=captain, name="Block", destination="Hue",
                                   start_date=date(2026, 6, 1), end_date=date(2026, 6, 2),
                                   request_id=key).pk
            finally:
                connections.close_all()

        real_replay = lifecycle._replay_created_trip
        lookups = []
        second_missed = threading.Event()

        def counted_replay(*args):
            result = real_replay(*args)
            lookups.append(result is not None)
            if lookups == [False, False]:
                second_missed.set()
            return result

        with (
            patch.object(lifecycle, "seed_starter_timeline_days", side_effect=slow_seed),
            patch.object(lifecycle, "_replay_created_trip", side_effect=counted_replay),
            ThreadPoolExecutor(2) as pool,
        ):
            first = pool.submit(create, 0)
            self.assertTrue(seeded.wait(timeout=10))
            second = pool.submit(create, 1)
            # Once the second lookup misses, its insert hits the unique index either
            # while the first row is uncommitted or right after it commits.
            self.assertTrue(second_missed.wait(timeout=10))
            release.set()
            ids = {first.result(timeout=10), second.result(timeout=10)}

        # Two misses before the inserts, then one hit after the unique violation.
        self.assertEqual(sorted(lookups), [False, False, True])
        self.assertEqual(len(ids), 1)
        self.assertEqual(Trip.objects.filter(created_by=captain).count(), 1)


class StartTripRetryTests(APITestCase):
    def setUp(self):
        self.captain = create_completed_user("start-cap@example.com", "startcap", "STC001")
        self.member = create_completed_user("start-mem@example.com", "startmem", "STM001")
        self.trip = make_trip_with_timeline(captain=self.captain, members=[self.member])
        self.url = f"/api/trips/{self.trip.pk}/start"

    def _start(self, user, body=None):
        return self.client.post(self.url, body or {}, format="json", **_auth(user))

    def test_same_key_returns_current_state_instead_of_conflict(self):
        body = {"request_id": str(uuid.uuid4())}
        first = self._start(self.captain, body)
        second = self._start(self.captain, body)

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.data, {"status": TripStatus.ONGOING})
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.started_by, self.captain)

    def test_different_or_missing_key_still_conflicts(self):
        self._start(self.captain, {"request_id": str(uuid.uuid4())})

        other_key = self._start(self.captain, {"request_id": str(uuid.uuid4())})
        no_key = self._start(self.captain)

        self.assertEqual(other_key.status_code, 409)
        self.assertEqual(no_key.status_code, 409)
        self.assertEqual(no_key.data["error_code"], "INVALID_STATUS_TRANSITION")

    def test_key_from_a_different_actor_does_not_replay(self):
        body = {"request_id": str(uuid.uuid4())}
        self._start(self.captain, body)
        transfer_captaincy(
            self.trip.pk, self.captain,
            captain_membership_id=TripMember.objects.get(trip=self.trip, user=self.captain).pk,
            target_membership_id=TripMember.objects.get(trip=self.trip, user=self.member).pk,
            trip_updated_at=Trip.objects.get(pk=self.trip.pk).updated_at,
        )

        res = self._start(self.member, body)

        self.assertEqual(res.status_code, 409)

    def test_former_captain_cannot_replay(self):
        body = {"request_id": str(uuid.uuid4())}
        self._start(self.captain, body)
        TripMember.objects.filter(trip=self.trip).update(role=TripRole.MEMBER)

        self.assertEqual(self._start(self.captain, body).status_code, 403)

    def test_rejects_an_invalid_key(self):
        res = self._start(self.captain, {"request_id": "not-a-uuid"})

        self.assertEqual(res.status_code, 400)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.status, TripStatus.PLANNING)


class StartTripRaceTests(TransactionTestCase):
    def test_concurrent_retries_both_succeed(self):
        captain = create_completed_user("start-race@example.com", "startrace", "SRC001")
        trip = make_trip_with_timeline(captain=captain)
        body = {"request_id": str(uuid.uuid4())}
        barrier = Barrier(2, timeout=10)

        def post(_):
            try:
                client = APIClient()
                client.force_authenticate(captain)
                barrier.wait()
                return client.post(f"/api/trips/{trip.pk}/start", body, format="json").status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(post, range(2))), [200, 200])


class SendInvitationsRetryTests(APITestCase):
    def setUp(self):
        self.captain = create_completed_user("inv-cap@example.com", "invcap", "INC001")
        self.friend1 = create_completed_user("inv-f1@example.com", "invf1", "INF001")
        self.friend2 = create_completed_user("inv-f2@example.com", "invf2", "INF002")
        _befriend(self.captain, self.friend1)
        _befriend(self.captain, self.friend2)
        self.trip = make_trip_with_timeline(captain=self.captain)
        self.url = f"/api/trips/{self.trip.pk}/invitations"

    def _send(self, ids, key):
        body = {"invitee_ids": [str(user.pk) for user in ids], "request_id": key}
        return self.client.post(self.url, body, format="json", **_auth(self.captain))

    def test_same_key_returns_the_batch_without_new_invitations(self):
        key = str(uuid.uuid4())
        first = self._send([self.friend1, self.friend2], key)
        second = self._send([self.friend2, self.friend1], key)

        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertCountEqual(
            [row["id"] for row in second.data["invitations"]],
            [row["id"] for row in first.data["invitations"]],
        )
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 2)

    def test_replay_reports_the_current_status(self):
        key = str(uuid.uuid4())
        self._send([self.friend1], key)
        TripInvitation.objects.filter(trip=self.trip).update(status=InvitationStatus.DECLINED)

        res = self._send([self.friend1], key)

        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["invitations"][0]["status"], InvitationStatus.DECLINED)
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 1)

    def test_same_key_with_different_invitees_is_a_conflict(self):
        key = str(uuid.uuid4())
        self._send([self.friend1], key)

        res = self._send([self.friend1, self.friend2], key)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "REQUEST_ALREADY_PROCESSED")
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 1)

    def test_replay_survives_invitee_deactivation(self):
        key = str(uuid.uuid4())
        first = self._send([self.friend1, self.friend2], key)
        User.objects.filter(pk=self.friend2.pk).update(is_active=False)

        res = self._send([self.friend1, self.friend2], key)

        self.assertEqual(res.status_code, 201)
        self.assertCountEqual(
            [row["id"] for row in res.data["invitations"]],
            [row["id"] for row in first.data["invitations"]],
        )
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 2)

    def test_new_key_for_an_inactive_invitee_is_not_found(self):
        User.objects.filter(pk=self.friend2.pk).update(is_active=False)

        res = self._send([self.friend2], str(uuid.uuid4()))

        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "INVITE_ERROR")
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())

    def test_reused_key_with_an_inactive_invitee_matches_an_unknown_user(self):
        key = str(uuid.uuid4())
        self._send([self.friend1], key)
        User.objects.filter(pk=self.friend2.pk).update(is_active=False)

        inactive = self._send([self.friend1, self.friend2], key)
        unknown = self.client.post(
            self.url,
            {"invitee_ids": [str(self.friend1.pk), str(uuid.uuid4())], "request_id": key},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(inactive.status_code, 400)
        self.assertEqual(inactive.data, unknown.data)
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 1)

    def test_new_key_for_a_pending_invitee_still_fails(self):
        self._send([self.friend1], str(uuid.uuid4()))

        res = self._send([self.friend1], str(uuid.uuid4()))

        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "ALREADY_INVITED")


class CreateActivityRetryTests(APITestCase):
    def setUp(self):
        self.captain = create_completed_user("act-cap@example.com", "actcap", "ACT001")
        self.trip = make_trip_with_timeline(captain=self.captain)
        self.section = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))

    def _url(self, section):
        return f"/api/trips/{self.trip.pk}/timeline/sections/{section.pk}/activities"

    def _create(self, section, **overrides):
        body = {"title": "Breakfast", "time_mode": "FLEXIBLE", "system_type": "FOOD", **overrides}
        return self.client.post(self._url(section), body, format="json", **_auth(self.captain))

    def test_same_key_returns_the_first_activity(self):
        key = str(uuid.uuid4())
        first = self._create(self.section, request_id=key)
        second = self._create(self.section, request_id=key)

        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.data["activity"]["id"], first.data["activity"]["id"])
        self.assertEqual(TimelineActivity.objects.filter(trip=self.trip).count(), 1)

    def test_same_key_with_a_different_activity_is_a_conflict(self):
        key = str(uuid.uuid4())
        self._create(self.section, request_id=key)
        other_day = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 2))

        changed_title = self._create(self.section, request_id=key, title="Lunch")
        changed_day = self._create(other_day, request_id=key)

        self.assertEqual(changed_title.status_code, 409)
        self.assertEqual(changed_title.data["error_code"], "REQUEST_ALREADY_PROCESSED")
        self.assertEqual(changed_day.status_code, 409)
        self.assertEqual(TimelineActivity.objects.filter(trip=self.trip).count(), 1)

    def test_same_key_with_any_changed_field_is_a_conflict(self):
        key = str(uuid.uuid4())
        self._create(self.section, request_id=key, note="Bring cash")

        res = self._create(self.section, request_id=key, note="Bring a card")

        self.assertEqual(res.status_code, 409)
        self.assertEqual(TimelineActivity.objects.filter(trip=self.trip).count(), 1)

    def test_replay_checks_the_original_request_not_later_edits(self):
        key = str(uuid.uuid4())
        first = self._create(self.section, request_id=key)
        TimelineActivity.objects.filter(pk=first.data["activity"]["id"]).update(title="Brunch")

        res = self._create(self.section, request_id=key)

        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["activity"]["id"], first.data["activity"]["id"])
        self.assertEqual(res.data["activity"]["title"], "Brunch")

    def test_without_a_key_each_call_creates_an_activity(self):
        self._create(self.section)
        self._create(self.section)

        self.assertEqual(TimelineActivity.objects.filter(trip=self.trip).count(), 2)
