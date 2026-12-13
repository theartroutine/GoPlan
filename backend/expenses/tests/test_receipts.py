from unittest.mock import patch
from uuid import uuid4

from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from expenses.models import Expense, ExpenseContribution, ExpenseLedgerEntry, ExpenseProposal
from expenses.services import delete_expense
from expenses.tests.test_expense_api import _auth
from expenses.tests.test_proposals import ProposalFixtures
from trips.models import TripMember, TripRole
from trips.services import leave_trip, transfer_captaincy


class ReceiptTests(ProposalFixtures, APITestCase):
    def setUp(self):
        super().setUp()
        selected = [self.captain, self.payer, self.third]
        self.payload.update(
            participant_ids=[str(user.pk) for user in selected],
            participant_membership_ids=[str(self.trip.memberships.get(user=user).pk) for user in selected],
            check_participant_order=True,
        )

    def create(self, **changes):
        return self.client.post(
            f"/api/trips/{self.trip.pk}/expenses", {**self.payload, **changes}, format="json", **_auth(self.captain),
        )

    def test_direct_retry_is_one_unfunded_expense_even_after_lost_response(self):
        first = self.create()
        self.assertEqual(first.status_code, 201)
        self.assertEqual(self.create().json(), first.json())
        self.assertEqual(self.create(total_amount="200000").status_code, 409)
        self.assertEqual(self.create(collector_id=str(self.payer.pk)).status_code, 409)
        self.assertEqual(ExpenseLedgerEntry.objects.count(), 1)
        self.assertFalse(ExpenseContribution.objects.exists())
        delete_expense(trip_id=self.trip.pk, actor=self.captain, expense_id=first.data["id"])
        self.assertEqual(self.create().status_code, 409)
        self.assertFalse(Expense.objects.exists())

    def test_rejoined_last_participant_cannot_inherit_the_reviewed_share(self):
        proposal = self.submit()
        self.assertEqual(proposal.status_code, 201)
        self.assertNotIn("membership_id", proposal.data["participants"][0])
        leave_trip(self.trip.pk, self.third)
        TripMember.objects.create(trip=self.trip, user=self.third, role=TripRole.MEMBER)
        self.assertEqual(self.create().status_code, 409)
        self.assertEqual(self.submit(request_id=str(uuid4()), title="New").status_code, 409)
        self.assertEqual(self.decide(proposal.data["id"]).status_code, 409)
        self.assertFalse(ExpenseLedgerEntry.objects.exists())

    def test_only_the_current_captain_can_read_and_approve_after_transfer(self):
        proposal = self.submit().data
        transfer_captaincy(
            self.trip.pk, self.captain, captain_membership_id=self.trip.memberships.get(user=self.captain).pk,
            target_membership_id=self.trip.memberships.get(user=self.other).pk, trip_updated_at=self.trip.updated_at,
        )
        self.assertEqual(self.client.get(self.url, **_auth(self.captain)).data, [])
        self.assertEqual(self.client.get(self.url, **_auth(self.other)).data, [proposal])
        self.assertEqual(self.create().status_code, 403)
        self.assertEqual(self.decide(proposal["id"]).status_code, 403)
        self.assertEqual(self.decide(proposal["id"], actor=self.other).status_code, 200)
        self.assertEqual(ExpenseContribution.objects.get().user, self.payer)

    def test_scan_metrics_are_bounded_private_nonbillable_and_separately_throttled(self):
        url = f"/api/trips/{self.trip.pk}/receipt-scans"
        data = {"outcome": "failed", "latency_ms": 157, "retry": True}

        def record(user, **changes):
            return self.client.post(url, {**data, **changes}, format="json", **_auth(user))

        self.assertEqual(self.client.post(url, data, format="json").status_code, 401)
        self.assertEqual(record(self.outsider).status_code, 404)
        for changes in ({"outcome": "secret"}, {"latency_ms": -1}, {"retry": "secret"}, {"text": "secret"}):
            self.assertEqual(record(self.payer, **changes).status_code, 400)
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "receipt_scans": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates), self.assertLogs("goplan.receipts") as logs:
            self.assertEqual(record(self.third).status_code, 200)
            self.assertEqual(record(self.third).status_code, 429)
        self.assertEqual(len(logs.records), 1)
        self.assertEqual(logs.records[0].scan, dict(data, engine="local", provider_calls=0, cost_usd="0"))
        self.assertFalse(ExpenseLedgerEntry.objects.exists())
        self.assertFalse(ExpenseProposal.objects.exists())
