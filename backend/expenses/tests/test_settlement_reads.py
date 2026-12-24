"""Reads repeated under one trip lock, and the races those reads must survive (#395)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier
from unittest.mock import patch

from django.db import connection, connections
from django.test import TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient, APITestCase

from expenses.models import (
    Expense,
    ExpenseContribution,
    ExpenseLedgerEntry,
    ExpenseLedgerEventType,
    SettlementStatus,
    SettlementTransfer,
    TripSettlement,
)
from expenses.services import create_expense, finalize_settlement, set_contribution
from expenses.tests.test_proposals import ProposalFixtures
from test_helpers import auth_headers as _auth
from trips.models import Trip, TripStatus
from trips.services import leave_trip


class SettlementReadFixtures(ProposalFixtures):
    def setUp(self):
        super().setUp()
        self.trip.status = TripStatus.ONGOING
        self.trip.save()
        self.base = f"/api/trips/{self.trip.pk}"

    def bill(self, total, paid=(), people=None, collector=None):
        expense = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Bill", total_amount=Decimal(total),
            participant_ids=[user.pk for user in people or [self.captain, self.payer, self.third, self.other]],
            collector_id=(collector or self.captain).pk,
        )
        for user, amount in paid:
            set_contribution(
                trip_id=self.trip.pk, expense_id=expense.pk, target_user_id=user.pk, actor=self.captain,
                amount=Decimal(amount),
            )
        return expense


class SettlementReadTests(SettlementReadFixtures, APITestCase):
    def read(self, path, actor=None):
        response = self.client.get(f"{self.base}/{path}", **_auth(actor or self.captain))
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_several_payers_never_multiply_a_share_or_drop_an_unpaid_person(self):
        self.bill(400, [(self.captain, 50), (self.payer, 30)])
        self.bill(200, [(self.captain, 150), (self.payer, 90), (self.third, 10)], collector=self.third)
        self.bill(100, people=[self.captain, self.payer])
        leave_trip(self.trip.pk, self.payer)

        data = self.read("expenses")

        self.assertEqual(data["summary"], {
            "total_amount": "700", "paid_amount": "330", "missing_amount": "420", "surplus_amount": "50",
        })
        self.assertEqual(data["expense_counts"], {"all": 3, "attention": 3, "missing": 2, "overfunded": 1})
        self.assertEqual({key: row["balance"] for key, row in data["member_balances"].items()}, {
            str(self.captain.pk): "0",  # 200 paid, 100 + 50 + 50 owed
            str(self.payer.pk): "-80",  # 120 paid, 100 + 50 + 50 owed, still counted after leaving
            str(self.third.pk): "-190",  # 10 paid, 100 + 50 owed, holds the 50 surplus
            str(self.other.pk): "-150",
        })
        people = {row["user_id"]: row for row in self.read("expenses/report")["people"]}
        former = people[str(self.payer.pk)]
        self.assertEqual(
            (former["former"], former["share_amount"], former["contributed_amount"], former["net_amount"]),
            (True, "200", "120", "-80"),
        )
        self.assertEqual(people[str(self.other.pk)]["contributed_amount"], "0")
        self.assertEqual(people[str(self.third.pk)]["surplus_held"], "50")

    def test_finalizing_reads_each_fact_once_under_the_lock(self):
        self.bill(400, [(self.captain, 400)])

        with CaptureQueriesContext(connection) as queries:
            finalize_settlement(trip_id=self.trip.pk, actor=self.captain)

        def reads(table):
            return sum(f'FROM "{table}"' in q["sql"] and q["sql"].startswith("SELECT") for q in queries)

        self.assertEqual(reads("trips_trip"), 1)
        self.assertEqual(reads("trips_tripmember"), 1)
        # The check for an active settlement, then the new one with its transfers.
        self.assertEqual(reads("expenses_tripsettlement"), 2)
        self.assertEqual(reads("expenses_settlementtransfer"), 1)
        self.assertEqual(reads("accounts_user"), 0)

    def test_settled_reads_do_not_repeat_the_trip_or_the_transfer_parties(self):
        self.bill(400, [(self.captain, 400)])
        finalize_settlement(trip_id=self.trip.pk, actor=self.captain)

        # Auth user, membership, version, page, settlement, transfers, bills, balances.
        with self.assertNumQueries(8):
            data = self.read("expenses", self.other)
        self.assertEqual(len(data["settlement"]["transfers"]), 3)

    def test_failed_finalize_leaves_no_settlement_lock_or_ledger_entry(self):
        self.bill(400, [(self.captain, 400)])
        before = self.read("expenses")

        # Fail after the settlement, its transfers, the bill locks and the ledger entry are written.
        with (
            patch("expenses.services.invalidate_trip_tab", side_effect=RuntimeError("publish failed")),
            self.assertRaises(RuntimeError),
        ):
            finalize_settlement(trip_id=self.trip.pk, actor=self.captain)

        self.assertEqual(self.read("expenses"), before)
        self.assertFalse(TripSettlement.objects.exists())
        self.assertFalse(Expense.objects.exclude(locked_at=None).exists())
        self.assertFalse(
            ExpenseLedgerEntry.objects.filter(event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED).exists()
        )


class SettlementRaceTests(SettlementReadFixtures, TransactionTestCase):
    def race(self, *requests):
        barrier = Barrier(len(requests))

        def send(args):
            method, path, body, user = args
            try:
                barrier.wait(timeout=10)
                client = APIClient()
                return getattr(client, method)(
                    f"{self.base}/{path}", body, format="json", **_auth(user),
                ).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=len(requests)) as pool:
            return list(pool.map(send, requests))

    def finalized_events(self):
        return ExpenseLedgerEntry.objects.filter(event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED).count()

    def test_only_one_of_two_finalize_requests_settles(self):
        self.bill(400, [(self.captain, 400)])
        finalize = ("post", "settlement/finalize", {}, self.captain)

        self.assertCountEqual(self.race(finalize, finalize), [200, 409])

        self.assertEqual(TripSettlement.objects.count(), 1)
        self.assertEqual(SettlementTransfer.objects.count(), 3)
        self.assertEqual(self.finalized_events(), 1)

    def test_finalizing_uses_a_contribution_only_if_it_committed_first(self):
        expense = self.bill(400, [(self.captain, 400)])
        finalize = ("post", "settlement/finalize", {}, self.captain)
        # The bill becomes overfunded and the captain, who collects it, holds the surplus.
        change = ("patch", f"expenses/{expense.pk}/contributions/{self.payer.pk}", {"amount": "100"}, self.captain)

        settled, changed = self.race(finalize, change)

        self.assertEqual(settled, 200)
        self.assertIn(changed, [200, 409])
        saved = ExpenseContribution.objects.filter(expense=expense, user=self.payer).exists()
        self.assertEqual(saved, changed == 200)
        payers = set(SettlementTransfer.objects.values_list("payer_id", flat=True))
        # An accepted 100 covers the payer's share, so that person owes nothing.
        self.assertEqual(self.payer.pk in payers, changed == 409)
        self.assertEqual(sum(SettlementTransfer.objects.values_list("amount", flat=True)), 200 if saved else 300)

    def test_a_sent_transfer_and_a_reopen_never_both_succeed(self):
        self.bill(400, [(self.captain, 400)])
        finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        transfer = SettlementTransfer.objects.get(payer=self.payer)
        sent, reopened = self.race(
            ("post", f"settlement/transfers/{transfer.pk}/sent", {}, self.payer),
            ("post", "settlement/reopen", {}, self.captain),
        )

        self.assertIn((sent, reopened), [(200, 409), (404, 200)])
        status = TripSettlement.objects.get().status
        self.assertEqual(status, SettlementStatus.FINALIZED if sent == 200 else SettlementStatus.REOPENED)

    def test_completion_and_reopening_never_both_succeed(self):
        self.bill(400, [(self.captain, 400)])
        finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        review = self.client_class().get(f"{self.base}/close-out", **_auth(self.captain)).json()

        completed, reopened = self.race(
            ("post", "complete", {"expected_revision": review["revision"]}, self.captain),
            ("post", "settlement/reopen", {}, self.captain),
        )

        self.assertCountEqual([completed, reopened], [200, 409])
        self.assertEqual(Trip.objects.get(pk=self.trip.pk).status == TripStatus.COMPLETED, completed == 200)
        self.assertEqual(
            TripSettlement.objects.filter(status=SettlementStatus.FINALIZED).exists(), completed == 200,
        )
