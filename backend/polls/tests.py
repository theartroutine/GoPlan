import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier

from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient, APITestCase

from accounts.tokens import AccessToken
from polls.models import Poll, Vote
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripMember, TripRole, TripStatus
from trips.services import cancel_trip, create_trip


class PollFixtures:
    def setUp(self):
        self.captain, self.member, self.other = [
            create_completed_user(f"poll{i}@example.test", f"poll{i}", f"POLL0{i}") for i in range(3)
        ]
        self.trip = self.make_trip()
        self.membership = TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER)
        self.url = f"/api/trips/{self.trip.pk}/polls"
        self.draft = {"request_id": str(uuid.uuid4()), "question": " Where? ", "choices": [" Bay ", "Hill"]}

    def make_trip(self):
        return create_trip(
            captain=self.captain, name="Day trip", destination="Hue",
            start_date=date.today(), end_date=date.today(),
        )

    def post(self, actor, body, path=""):
        client = APIClient()
        client.force_authenticate(actor)
        return client.post(self.url + path, body, format="json")

    def open_poll(self):
        response = self.post(self.captain, self.draft)
        self.assertEqual(response.status_code, 201)
        poll = response.json()["polls"][0]
        self.vote = f"/{poll['id']}/vote"
        self.close = f"/{poll['id']}/close"
        self.first, self.second = ({"choice_id": choice["id"]} for choice in poll["choices"])
        return poll


class PollTests(PollFixtures, APITestCase):
    def test_input_and_idempotency(self):
        for invalid in (
            {"question": " "}, {"question": "a" * 201}, {"choices": ["A"]}, {"choices": ["A", " "]},
            {"choices": ["HA  LONG", " ha long "]}, {"choices": ["A", "B" * 101]}, {"choices": [1, 2]},
            {"choices": [str(i) for i in range(11)]}, {"closed": True},
        ):
            self.assertEqual(self.post(self.captain, self.draft | invalid).status_code, 400)
        poll = self.open_poll()
        self.assertEqual(poll["question"], "Where?")
        self.assertEqual(poll["choices"][0]["label"], "Bay")
        self.assertEqual(self.open_poll(), poll)
        self.assertEqual(self.post(self.captain, self.draft | {"question": "Why?"}).status_code, 409)
        self.assertEqual(Poll.objects.count(), 1)
        Poll.objects.bulk_create([Poll(trip=self.trip, request_id=uuid.uuid4(), question="Q") for _ in range(29)])
        self.assertEqual(self.post(self.captain, self.draft | {"request_id": str(uuid.uuid4())}).status_code, 409)

    def test_authentication_and_scope(self):
        self.open_poll()
        self.assertEqual(self.client.get(self.url).status_code, 401)
        auth = {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(self.member)}"}
        self.member.is_active = False
        self.member.save(update_fields=["is_active"])
        self.assertEqual(self.client.post(self.url + self.vote, self.first, format="json", **auth).status_code, 401)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        for path, body in [("", self.draft), (self.vote, self.first), (self.close, {})]:
            self.assertEqual(self.post(self.other, body, path).status_code, 404)
        other_url = f"/api/trips/{self.make_trip().pk}/polls"
        self.client.force_authenticate(self.captain)
        other_poll = self.client.post(other_url, self.draft, format="json").json()["polls"][0]
        wrong = {"choice_id": other_poll["choices"][0]["id"]}
        self.assertEqual(self.post(self.captain, wrong, self.vote).status_code, 400)
        self.assertEqual(self.client.post(other_url + self.close, {}, format="json").status_code, 404)
        self.assertFalse(Vote.objects.exists())

    def test_rejoin_keeps_one_private_ballot(self):
        poll = self.open_poll()
        self.post(self.member, self.first, self.vote)
        self.client.force_authenticate(self.member)
        for status in (MemberStatus.LEFT, MemberStatus.REMOVED):
            self.membership.status = status
            self.membership.save(update_fields=["status"])
            self.assertEqual(self.client.get(self.url).status_code, 404)
            self.assertEqual(self.post(self.member, self.second, self.vote).status_code, 404)
        self.client.force_authenticate(self.captain)
        poll["total"] = 1
        poll["choices"][0]["votes"] = 1
        self.assertEqual(self.client.get(self.url).json()["polls"], [poll])
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER)
        updated = self.post(self.member, self.second, self.vote).json()["polls"][0]
        self.assertEqual(updated["my_choice_id"], self.second["choice_id"])
        self.assertEqual([row["votes"] for row in updated["choices"]], [0, 1])

    def test_current_captain_and_terminal_state(self):
        self.open_poll()
        self.trip.memberships.filter(user=self.captain).update(role=TripRole.MEMBER)
        self.trip.memberships.filter(user=self.member).update(role=TripRole.CAPTAIN)
        self.trip.status = TripStatus.ONGOING
        self.trip.save(update_fields=["status"])
        new = self.draft | {"request_id": str(uuid.uuid4())}
        self.assertEqual(self.post(self.captain, new).status_code, 403)
        self.assertEqual(self.post(self.captain, {}, self.close).status_code, 403)
        self.assertEqual(self.post(self.member, new).status_code, 201)
        self.assertEqual(self.post(self.member, self.first, self.vote).status_code, 200)
        self.assertEqual(self.post(self.member, {}, self.close).status_code, 200)
        self.assertEqual(self.post(self.member, {}, self.close).status_code, 200)
        self.assertEqual(self.post(self.captain, self.second, self.vote).status_code, 409)
        self.client.force_authenticate(self.member)
        other = self.client.get(self.url).json()["polls"][0]
        for status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            self.trip.status = status
            self.trip.save(update_fields=["status"])
            result = self.client.get(self.url).json()
            self.assertFalse(result["can_manage"] or result["can_vote"])
            self.assertEqual(self.post(self.member, new).status_code, 409)
            for action, body in [("vote", {"choice_id": other["choices"][0]["id"]}), ("close", {})]:
                self.assertEqual(self.post(self.member, body, f"/{other['id']}/{action}").status_code, 409)


class ConcurrentPollTests(PollFixtures, TransactionTestCase):
    def race(self, left, right):
        barrier = Barrier(2, timeout=10)

        def run(action):
            try:
                barrier.wait()
                return action()
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(run, [left, right]))

    def test_duplicate_create_and_competing_selections(self):
        def create():
            return self.post(self.captain, self.draft).status_code

        self.assertEqual(self.race(create, create), [201, 201])
        self.assertEqual(Poll.objects.count(), 1)
        self.open_poll()
        responses = self.race(
            lambda: self.post(self.member, self.first, self.vote),
            lambda: self.post(self.member, self.second, self.vote),
        )
        self.assertEqual([r.json()["polls"][0]["total"] for r in responses], [1, 1])
        self.assertEqual(Vote.objects.count(), 1)

    def test_vote_vs_close_freezes_the_returned_tally(self):
        self.open_poll()
        vote, closed = self.race(
            lambda: self.post(self.member, self.first, self.vote),
            lambda: self.post(self.captain, {}, self.close),
        )
        self.assertIn(vote.status_code, [200, 409])
        tally = closed.json()["polls"][0]
        self.assertTrue(tally["closed"])
        self.assertEqual(tally["total"], int(vote.status_code == 200))
        self.assertEqual(Vote.objects.count(), tally["total"])

    def test_vote_vs_cancellation(self):
        self.open_poll()
        vote, _ = self.race(
            lambda: self.post(self.member, self.first, self.vote),
            lambda: cancel_trip(self.trip.pk, self.captain),
        )
        self.assertIn(vote.status_code, [200, 409])
        self.assertEqual(self.post(self.member, self.second, self.vote).status_code, 409)
        self.assertEqual(Vote.objects.count(), int(vote.status_code == 200))
