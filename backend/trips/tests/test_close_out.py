from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.utils import timezone
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from checklists.models import Task
from expenses.models import ExpenseProposal
from expenses.proposals import submit_proposal
from expenses.services import (
    create_expense, finalize_settlement, mark_transfer_sent, reopen_settlement, set_contribution,
)
from test_helpers import create_completed_user
from trips.models import InvitationStatus, TripStatus
from trips.services import transfer_captaincy
from trips.tests.test_captain_actions import _add_member, _make_invitation, _make_trip
from trips.tests.timeline_helpers import make_timeline_activity, make_timeline_section


class CloseOutTests(APITestCase):
    def setUp(self):
        self.lead, self.member, self.other = [
            create_completed_user(f"close{i}@example.test", f"close{i}", f"END00{i}") for i in range(3)
        ]
        self.trip = _make_trip(self.lead, status=TripStatus.ONGOING)
        self.trip.currency_code = "USD"
        self.trip.save()
        self.trip.refresh_from_db()
        self.member_row = _add_member(self.trip, self.member)
        self.invitation = _make_invitation(self.trip, self.lead, self.other)
        self.url = f"/api/trips/{self.trip.id}/close-out"
        self.complete = f"/api/trips/{self.trip.id}/complete"
        self.client.force_authenticate(self.lead)

    def review(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        return response.json()

    def finish(self, review):
        return self.client.post(self.complete, {"expected_revision": review["revision"]}, format="json")

    def pending(self):
        return submit_proposal(
            trip_id=self.trip.id, actor=self.member, request_id=uuid4(), title="Private", description="",
            total_amount=Decimal("5.01"), currency_code="USD", participant_ids=[self.lead.id, self.member.id],
        )

    def test_no_expenses_can_complete_with_partial_work_and_pending_proposals(self):
        section = make_timeline_section(trip=self.trip)
        for index, status in enumerate(["DONE", "CANCELLED", "IN_PROGRESS", "UPCOMING"]):
            make_timeline_activity(trip=self.trip, section=section, status=status, position=index)
        for deleted, done in [(False, True), (False, False), (True, False)]:
            Task.objects.create(trip=self.trip, title="Packing", request_id=uuid4(), deleted=deleted,
                                completed_at=timezone.now() if done else None)
        proposal = self.pending()
        review = self.review()
        self.assertEqual(review["activities"], {"done": 1, "total": 3})
        self.assertEqual(review["tasks"], {"done": 1, "total": 2})
        self.assertEqual(review["pending_invitations"], 1)
        self.assertEqual(review["pending_proposals"], 1)
        self.assertEqual(review["expense_count"], 0)
        self.assertFalse(review["settlement_finalized"])
        self.assertEqual(self.review(), review)
        self.assertFalse(self.trip.expenses.exists())
        self.assertEqual(self.finish(review).status_code, 200)
        self.invitation.refresh_from_db()
        self.assertEqual(self.invitation.status, InvitationStatus.CANCELLED)
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, ExpenseProposal.Status.PENDING)
        self.assertEqual(self.client.get(self.url).status_code, 409)
        self.assertEqual(self.finish(review).status_code, 409)
        self.assertFalse(self.trip.settlements.exists())

    def test_only_current_captain_and_no_role_leakage_after_transfer(self):
        review = self.review()
        transfer_captaincy(
            self.trip.pk, self.lead, captain_membership_id=self.trip.memberships.get(user=self.lead).id,
            target_membership_id=self.member_row.id, trip_updated_at=self.trip.updated_at,
        )
        for actor, status in [(None, 401), (self.other, 404), (self.lead, 403)]:
            self.client.force_authenticate(actor)
            self.assertEqual(self.client.get(self.url).status_code, status)
            self.assertEqual(self.finish(review).status_code, status)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.finish(review).data["error_code"], "CLOSE_OUT_CHANGED")
        self.assertEqual(self.finish(self.review()).status_code, 200)

    def test_stale_and_invalid_requests_leave_invitations_and_trip_open(self):
        review = self.review()
        self.pending()
        for value in [None, "", "bad"]:
            self.assertEqual(self.client.post(self.complete, {"expected_revision": value}, format="json").status_code, 400)
        self.assertEqual(self.client.post(self.complete, {"revision": review["revision"]}, format="json").status_code, 400)
        self.assertEqual(self.finish(review).data["error_code"], "CLOSE_OUT_CHANGED")
        review = self.review()
        Task.objects.create(trip=self.trip, title="Pack", request_id=uuid4())
        self.assertEqual(self.finish(review).data["error_code"], "CLOSE_OUT_CHANGED")
        self.invitation.refresh_from_db()
        self.trip.refresh_from_db()
        self.assertEqual(self.invitation.status, InvitationStatus.PENDING)
        self.assertEqual(self.trip.status, TripStatus.ONGOING)

    def test_settlement_is_authoritative_before_and_after_a_reopen(self):
        before = self.review()
        expense = create_expense(trip_id=self.trip.pk, actor=self.lead, title="Taxi", total_amount=Decimal("5.01"))
        self.assertEqual(self.finish(before).data["error_code"], "SETTLEMENT_REQUIRED")
        self.assertEqual(self.review()["missing_amount"], "5.01")
        set_contribution(trip_id=self.trip.pk, actor=self.lead, target_user_id=self.lead.id,
                         expense_id=expense.pk, amount=Decimal("7.01"))
        funded = self.review()
        self.assertEqual((funded["total_amount"], funded["missing_amount"]), ("5.01", "0.00"))
        self.assertEqual(self.finish(funded).data["error_code"], "SETTLEMENT_REQUIRED")
        finalize_settlement(trip_id=self.trip.pk, actor=self.lead)
        finalized = self.review()
        self.assertTrue(finalized["settlement_finalized"])
        self.assertEqual(finalized["unsent"], 1)
        reopen_settlement(trip_id=self.trip.pk, actor=self.lead)
        self.assertEqual(self.finish(finalized).data["error_code"], "SETTLEMENT_REQUIRED")
        settlement = finalize_settlement(trip_id=self.trip.pk, actor=self.lead)
        self.assertEqual(self.finish(finalized).data["error_code"], "CLOSE_OUT_CHANGED")
        mark_transfer_sent(trip_id=self.trip.pk, actor=self.member, transfer_id=settlement.transfers.get().pk)
        review = self.review()
        self.assertEqual((review["unsent"], review["awaiting_receipt"]), (0, 1))
        self.assertEqual(self.finish(review).status_code, 200)

    def test_preflight_is_scoped_separately_from_completion(self):
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES",
                          {**ScopedRateThrottle.THROTTLE_RATES, "trips_close_out": "1/hour"}):
            review = self.review()
            self.assertEqual(self.client.get(self.url).status_code, 429)
            self.assertEqual(self.finish(review).status_code, 200)
