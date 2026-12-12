import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier
from unittest.mock import patch

from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient, APITestCase
from rest_framework.throttling import ScopedRateThrottle

from expenses.models import Expense, ExpenseContribution, ExpenseLedgerEntry, ExpenseProposal
from expenses.services import create_expense, delete_expense, finalize_settlement, reopen_settlement, set_contribution
from expenses.tests.test_expense_api import _auth, _make_trip
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripMember, TripRole, TripStatus
from trips.services import complete_trip, leave_trip, transfer_captaincy


class ProposalFixtures:
    def setUp(self):
        self.captain, self.payer, self.third, self.other, self.outsider = [
            create_completed_user(f"propose{i}@example.test", f"payer{i}", f"PAY00{i}", display_name=name)
            for i, name in enumerate(["Captain", "Payer", "Third", "Other", "Outsider"])
        ]
        self.trip = _make_trip(self.captain)
        for user in [self.captain, self.payer, self.third, self.other]:
            TripMember.objects.create(
                trip=self.trip, user=user,
                role=TripRole.CAPTAIN if user == self.captain else TripRole.MEMBER,
            )
        self.url = f"/api/trips/{self.trip.id}/expense-proposals"
        self.payload = {
            "request_id": str(uuid.uuid4()), "title": "Taxi", "description": "Airport",
            "total_amount": "100000", "currency_code": "VND",
            "participant_ids": [str(user.id) for user in [self.third, self.payer, self.captain]],
        }

    def submit(self, viewer=None, **changes):
        return self.client.post(self.url, {**self.payload, **changes}, format="json", **_auth(viewer or self.payer))

    def decide(self, proposal_id, decision="APPROVED", actor=None, **changes):
        return self.client.post(
            f"{self.url}/{proposal_id}/decision", {"decision": decision, **changes},
            format="json", **_auth(actor or self.captain),
        )

    def fund_trip(self):
        expense = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Hotel", total_amount=Decimal(400))
        set_contribution(
            trip_id=self.trip.pk, actor=self.captain, target_user_id=self.captain.pk,
            expense_id=expense.pk, amount=Decimal(400),
        )


class ProposalTests(ProposalFixtures, APITestCase):
    def test_pending_is_private_and_has_no_financial_effect(self):
        response = self.submit()
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["proposer"]["id"], str(self.payer.id))
        self.assertEqual(response.data["status"], "PENDING")
        self.assertEqual([row["share_amount"] for row in response.data["participants"]], ["33334", "33333", "33333"])
        for viewer in [self.captain, self.payer]:
            self.assertEqual(self.client.get(self.url, **_auth(viewer)).json(), [response.json()])
        self.assertEqual(self.client.get(self.url, **_auth(self.other)).json(), [])
        self.assertFalse(Expense.objects.exists())
        self.assertFalse(ExpenseContribution.objects.exists())
        self.assertFalse(ExpenseLedgerEntry.objects.exists())

    def test_visibility_roles_and_forged_identity(self):
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.assertEqual(self.client.get(self.url, **_auth(self.outsider)).status_code, 404)
        self.assertEqual(self.submit(self.outsider).status_code, 404)
        self.assertEqual(self.submit(self.captain).status_code, 403)
        for key in ["proposer", "actor", "collector_id", "decided_by", "status"]:
            self.assertEqual(self.submit(**{key: str(self.other.pk)}).status_code, 400)
        proposal_id = self.submit().data["id"]
        self.assertEqual(self.decide(proposal_id, actor=self.outsider).status_code, 404)
        self.assertEqual(self.decide(proposal_id, actor=self.payer).status_code, 403)
        self.assertEqual(self.decide(proposal_id, "REJECTED", actor=self.other).status_code, 403)
        self.assertEqual(self.decide(proposal_id, "PENDING").status_code, 400)
        self.assertEqual(self.decide(proposal_id, total_amount="1").status_code, 400)
        other_trip = _make_trip(self.captain)
        TripMember.objects.create(trip=other_trip, user=self.captain, role=TripRole.CAPTAIN)
        self.url = f"/api/trips/{other_trip.pk}/expense-proposals"
        self.assertEqual(self.decide(proposal_id).status_code, 404)
        self.assertEqual(ExpenseProposal.objects.get().status, "PENDING")
        self.assertFalse(Expense.objects.exists())

    def test_invalid_currency_amounts_and_participants(self):
        for amount in ["0", "-1", "1.01", "1000000000000", "NaN"]:
            self.assertEqual(self.submit(total_amount=amount).status_code, 400)
        self.assertEqual(self.submit(currency_code="USD").status_code, 409)
        self.assertEqual(self.submit(title="  ").status_code, 400)
        self.assertEqual(self.submit(description="x" * 2001).status_code, 400)
        payer = str(self.payer.pk)
        for ids in [None, [], [payer, payer], [str(self.other.id)], ["invalid"]]:
            self.assertEqual(self.submit(participant_ids=ids).status_code, 400)
        for invalid in [self.outsider.pk, self.trip.memberships.get(user=self.third).pk]:
            self.assertEqual(self.submit(participant_ids=[payer, str(invalid)]).status_code, 409)
        self.assertFalse(ExpenseProposal.objects.exists())

    def test_separate_list_and_review_throttles(self):
        proposal_id = self.submit().data["id"]
        rates = {
            **ScopedRateThrottle.THROTTLE_RATES,
            "expense_proposals": "1/hour",
            "expense_proposal_decision": "1/hour",
        }
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            self.assertEqual(self.client.get(self.url, **_auth(self.captain)).status_code, 200)
            self.assertEqual(self.client.get(self.url, **_auth(self.captain)).status_code, 429)
            self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 200)
            self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 429)

    def test_fractional_currency_snapshot_preserves_cents(self):
        self.trip.currency_code = "USD"
        self.trip.save()
        response = self.submit(currency_code="USD", total_amount="10.01")
        self.assertEqual(response.status_code, 201)
        self.assertEqual([row["share_amount"] for row in response.data["participants"]], ["3.34", "3.34", "3.33"])

    def test_replay_and_rejection(self):
        proposal_id = self.submit().data["id"]
        self.assertEqual(self.submit().data["id"], proposal_id)
        self.assertEqual(self.submit(title="Changed").status_code, 409)
        self.assertEqual(self.submit(request_id=str(uuid.uuid4())).status_code, 409)
        rejected = self.decide(proposal_id, "REJECTED")
        self.assertEqual(rejected.status_code, 200)
        self.assertEqual(rejected.data["decided_by"]["id"], str(self.captain.id))
        self.assertIsNotNone(rejected.data["decided_at"])
        self.assertEqual(self.submit().data["status"], "REJECTED")
        self.assertEqual(self.decide(proposal_id).status_code, 409)
        self.assertFalse(ExpenseLedgerEntry.objects.exists())
        self.assertFalse(Expense.objects.exists())
        self.assertFalse(ExpenseContribution.objects.exists())
        self.assertEqual(self.submit(request_id=str(uuid.uuid4())).status_code, 201)

    def test_stale_proposal_can_only_be_rejected(self):
        proposal_id = self.submit().data["id"]
        self.trip.currency_code = "USD"
        self.trip.save()
        self.assertEqual(self.decide(proposal_id).status_code, 409)
        self.trip.currency_code = "VND"
        self.trip.save()
        for user in [self.payer, self.third]:
            membership = self.trip.memberships.filter(user=user)
            membership.update(status=MemberStatus.REMOVED)
            self.assertEqual(self.decide(proposal_id).status_code, 409)
            membership.update(status=MemberStatus.ACTIVE)
        transfer_captaincy(
            self.trip.pk, self.captain, captain_membership_id=self.trip.memberships.get(user=self.captain).pk,
            target_membership_id=self.trip.memberships.get(user=self.payer).pk, trip_updated_at=self.trip.updated_at,
        )
        self.assertEqual(self.decide(proposal_id, actor=self.payer).status_code, 409)
        self.assertEqual(self.decide(proposal_id, "REJECTED", actor=self.payer).status_code, 200)
        self.assertFalse(ExpenseLedgerEntry.objects.exists())
        self.assertFalse(Expense.objects.exists())

    def test_rejoining_cannot_change_who_absorbs_the_remainder(self):
        # Exclude the captain so the payer gets the extra unit in the reviewed split.
        proposal = self.submit(
            participant_ids=[str(self.payer.id), str(self.third.id)], total_amount="101",
        ).data
        self.assertEqual(proposal["participants"][0]["share_amount"], "51")
        leave_trip(self.trip.pk, self.payer)
        self.assertEqual(self.client.get(self.url, **_auth(self.payer)).status_code, 404)
        TripMember.objects.create(trip=self.trip, user=self.payer, role=TripRole.MEMBER)
        self.assertEqual(self.decide(proposal["id"]).status_code, 409)
        self.assertFalse(Expense.objects.exists())
        self.assertEqual(ExpenseProposal.objects.get().status, "PENDING")

    def test_close_ignores_pending_and_freezes_writes(self):
        proposal_id = self.submit().data["id"]
        self.trip.status = TripStatus.ONGOING
        self.trip.save()
        complete_trip(self.trip.pk, self.captain)
        self.assertEqual(self.submit().status_code, 409)
        self.assertEqual(self.decide(proposal_id).status_code, 409)
        self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 409)
        self.assertEqual(self.client.get(self.url, **_auth(self.payer)).data[0]["status"], "PENDING")

    def test_settlement_ignores_pending_and_locks_until_reopened(self):
        proposal_id = self.submit().data["id"]
        self.fund_trip()
        settlement = finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        self.assertEqual(list(settlement.transfers.values_list("amount", flat=True)), [100, 100, 100])
        self.assertEqual(self.submit().status_code, 409)
        self.assertEqual(self.decide(proposal_id).status_code, 409)
        self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 409)
        reopen_settlement(trip_id=self.trip.pk, actor=self.captain)
        self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 200)

    def test_approval_records_exact_subset_and_single_payment(self):
        proposal_id = self.submit().data["id"]
        TripMember.objects.create(trip=self.trip, user=self.outsider, role=TripRole.MEMBER)
        approved = self.decide(proposal_id)
        self.assertEqual(approved.status_code, 200)
        expense = Expense.objects.get()
        self.assertEqual(approved.data["expense_id"], str(expense.pk))
        self.assertEqual((expense.created_by, expense.collector), (self.captain, self.payer))
        self.assertEqual(dict(expense.participants.values_list("user_id", "share_amount")), {
            self.captain.pk: 33334, self.payer.pk: 33333, self.third.pk: 33333,
        })
        payment = ExpenseContribution.objects.get()
        self.assertEqual((payment.user, payment.updated_by, payment.amount), (self.payer, self.captain, 100000))
        self.assertEqual(self.submit().data["status"], "APPROVED")
        self.assertEqual(self.decide(proposal_id).status_code, 409)
        self.assertEqual(self.decide(proposal_id, "REJECTED").status_code, 409)
        self.assertCountEqual(ExpenseLedgerEntry.objects.values_list("event_type", flat=True),
                              ["EXPENSE_CREATED", "CONTRIBUTION_SET"])
        dashboard = self.client.get(f"/api/trips/{self.trip.pk}/expenses", **_auth(self.payer)).data
        self.assertEqual(dashboard["summary"], {
            "total_amount": "100000", "paid_amount": "100000", "missing_amount": "0", "surplus_amount": "0",
        })
        self.assertEqual(dashboard["member_balances"], {
            str(self.payer.id): {"balance": "66667"}, str(self.third.id): {"balance": "-33333"},
            str(self.captain.id): {"balance": "-33334"},
        })
        settlement = finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        self.assertCountEqual(settlement.transfers.values_list("payer_id", "recipient_id", "amount"), [
            (self.captain.id, self.payer.id, 33334), (self.third.id, self.payer.id, 33333),
        ])
        reopen_settlement(trip_id=self.trip.pk, actor=self.captain)
        delete_expense(trip_id=self.trip.pk, expense_id=expense.pk, actor=self.captain)
        self.assertEqual(ExpenseProposal.objects.get().expense_id, expense.pk)
        self.assertEqual(self.decide(proposal_id).status_code, 409)

    def test_approval_rolls_back_failed_payment(self):
        proposal_id = self.submit().data["id"]
        with patch("expenses.proposals.set_contribution", side_effect=RuntimeError("payment failed")):
            with self.assertRaisesRegex(RuntimeError, "payment failed"):
                self.decide(proposal_id)
        self.assertFalse(Expense.objects.exists())
        self.assertFalse(ExpenseLedgerEntry.objects.exists())
        self.assertEqual(ExpenseProposal.objects.get().status, "PENDING")
        self.assertEqual(self.decide(proposal_id).status_code, 200)


class ProposalRaceTests(ProposalFixtures, TransactionTestCase):
    client_class = APIClient

    def race(self, *requests):
        barrier = Barrier(len(requests))

        def post(args):
            url, body, user = args
            try:
                barrier.wait(timeout=10)
                return APIClient().post(url, body, format="json", **_auth(user)).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=len(requests)) as pool:
            return list(pool.map(post, requests))

    def test_concurrent_submission_and_competing_decisions(self):
        submit = (self.url, self.payload, self.payer)
        self.assertEqual(self.race(submit, submit), [201, 201])
        proposal = ExpenseProposal.objects.get()
        url = f"{self.url}/{proposal.pk}/decision"
        approve = (url, {"decision": "APPROVED"}, self.captain)
        reject = (url, {"decision": "REJECTED"}, self.captain)
        self.assertCountEqual(self.race(approve, approve, reject), [200, 409, 409])
        proposal.refresh_from_db()
        count = int(proposal.status == "APPROVED")
        self.assertEqual(Expense.objects.count(), count)
        self.assertEqual(ExpenseContribution.objects.count(), count)
        self.assertEqual(ExpenseLedgerEntry.objects.count(), 2 * count)

    def test_rejection_and_settlement_serialize(self):
        self.fund_trip()
        proposal_id = self.submit().data["id"]
        reject = (f"{self.url}/{proposal_id}/decision", {"decision": "REJECTED"}, self.captain)
        finalize = (f"/api/trips/{self.trip.pk}/settlement/finalize", {}, self.captain)
        result, settled = self.race(reject, finalize)
        self.assertEqual(settled, 200)
        self.assertIn(result, [200, 409])
        self.assertEqual(Expense.objects.count(), 1)
        self.assertEqual(ExpenseLedgerEntry.objects.count(), 3)
        self.assertEqual(ExpenseProposal.objects.get().status, "REJECTED" if result == 200 else "PENDING")

    def test_approval_and_settlement_serialize(self):
        self.fund_trip()
        proposal_id = self.submit().data["id"]
        approve = (f"{self.url}/{proposal_id}/decision", {"decision": "APPROVED"}, self.captain)
        finalize = (f"/api/trips/{self.trip.pk}/settlement/finalize", {}, self.captain)
        result, settled = self.race(approve, finalize)
        self.assertEqual(settled, 200)
        self.assertIn(result, [200, 409])
        self.assertFalse(Expense.objects.filter(locked_at=None).exists())
        self.assertEqual(Expense.objects.count(), 1 + int(result == 200))
        self.assertEqual(ExpenseProposal.objects.get().status, "APPROVED" if result == 200 else "PENDING")
