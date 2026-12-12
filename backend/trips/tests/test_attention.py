from decimal import Decimal
from uuid import uuid4

from django.utils import timezone
from rest_framework.test import APITestCase

from checklists.models import Task
from expenses.models import SettlementStatus, TripSettlement
from expenses.proposals import decide_proposal, submit_proposal
from polls.models import Choice, Poll, Vote
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripRole, TripStatus
from trips.services import get_trip_attention
from trips.tests.test_captain_actions import _add_member, _make_trip


class AttentionTests(APITestCase):
    def setUp(self):
        self.lead, self.member, self.payer = [
            create_completed_user(f"action{i}@example.test", f"action{i}", f"ACT00{i}") for i in range(3)
        ]
        self.trip = _make_trip(self.lead)
        self.row = _add_member(self.trip, self.member)
        _add_member(self.trip, self.payer)
        self.url = f"/api/trips/{self.trip.pk}/attention"

    def summary(self, user):
        self.client.force_authenticate(user)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        return response.json()

    def test_only_outstanding_assignments_and_unanswered_open_polls(self):
        for closed, voter in [(True, None), (False, self.member), (False, self.lead)]:
            poll = Poll.objects.create(trip=self.trip, question="Lunch?", request_id=uuid4(), closed=closed)
            choice = Choice.objects.create(poll=poll, label="Cafe", position=0)
            if voter:
                Vote.objects.create(poll=poll, choice=choice, user=voter)
        for fields in [{}, {"deleted": True}, {"completed_at": timezone.now()}, {"assignee": None}]:
            Task.objects.create(trip=self.trip, title="Pack", request_id=uuid4(),
                                **{"assignee": self.row, **fields})
        self.assertEqual(self.summary(self.member), {
            "role": "MEMBER", "status": "PLANNING", "unvoted_polls": 1, "assigned_tasks": 1,
            "review_proposals": None,
        })
        self.assertEqual(self.summary(self.payer)["assigned_tasks"], 0)
        self.row.status = MemberStatus.LEFT
        self.row.save()
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        _add_member(self.trip, self.member)
        self.assertEqual(self.summary(self.member)["assigned_tasks"], 0)
        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        self.assertEqual(self.summary(self.member)["unvoted_polls"], 0)

    def test_review_count_follows_current_role_and_settlement_lock(self):
        for title in ["Bus", "Train"]:
            proposal = submit_proposal(
                trip_id=self.trip.pk, actor=self.payer, request_id=uuid4(), title=title, description="",
                currency_code=self.trip.currency_code, total_amount=Decimal("50000"),
                participant_ids=[self.payer.pk, self.member.pk],
            )
        decide_proposal(trip_id=self.trip.pk, actor=self.lead, proposal_id=proposal.pk, decision="REJECTED")
        with self.assertNumQueries(5):
            self.assertEqual(get_trip_attention(self.trip.pk, self.lead)["review_proposals"], 1)
        for viewer in (self.member, self.payer):
            with self.assertNumQueries(3):
                self.assertIsNone(get_trip_attention(self.trip.pk, viewer)["review_proposals"])
        self.trip.memberships.filter(user=self.lead).update(role=TripRole.MEMBER)
        self.trip.memberships.filter(user=self.member).update(role=TripRole.CAPTAIN)
        self.assertIsNone(self.summary(self.lead)["review_proposals"])
        self.assertEqual(self.summary(self.member)["review_proposals"], 1)
        TripSettlement.objects.create(trip=self.trip, status=SettlementStatus.FINALIZED)
        self.assertIsNone(self.summary(self.member)["review_proposals"])
