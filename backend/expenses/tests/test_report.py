from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from expenses.models import Expense, ExpenseParticipant
from expenses.services import create_expense, finalize_settlement, set_contribution
from expenses.tests.test_proposals import ProposalFixtures
from test_helpers import create_verified_user
from trips.services import complete_trip, leave_trip, start_trip


class ExpenseReportTests(ProposalFixtures, APITestCase):
    def setUp(self):
        super().setUp()
        self.report = f"/api/trips/{self.trip.id}/expenses/report"

    def read(self, actor):
        self.client.force_authenticate(actor)
        return self.client.get(self.report)

    def test_private_empty_report_and_independent_throttle(self):
        self.assertEqual(self.read(None).status_code, 401)
        self.assertEqual(self.read(create_verified_user("unready@example.test")).status_code, 403)
        self.assertEqual(self.read(self.outsider).status_code, 404)
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES",
                          {**ScopedRateThrottle.THROTTLE_RATES, "expense_report": "1/hour"}):
            result = self.read(self.payer)
            self.assertEqual(result.status_code, 200)
            self.assertIn("no-store", result["Cache-Control"])
            self.assertEqual(result.json(), {
                "currency_code": "VND", "people": [], "expenses": [], "settlement": None,
                "summary": {"total_amount": "0", "paid_amount": "0", "missing_amount": "0", "surplus_amount": "0"},
            })
            self.assertEqual(self.read(self.payer).status_code, 429)
            self.assertEqual(self.client.get(self.report.removesuffix("/report")).status_code, 200)

    def test_reconciles_surplus_and_departed_snapshots_without_adding_payments_to_cost(self):
        self.trip.currency_code = "USD"
        self.trip.save()
        expense = create_expense(
            trip_id=self.trip.id, actor=self.captain, title="Lunch", total_amount=Decimal("10.01"),
            participant_ids=[self.captain.id, self.payer.id], split_mode="PERCENTAGE",
            split_values={self.captain.id: Decimal("25"), self.payer.id: Decimal("75")},
        )
        set_contribution(trip_id=self.trip.id, actor=self.captain, expense_id=expense.id,
                         target_user_id=self.captain.id, amount=Decimal("11.51"))
        self.payer.display_name = "Changed after the trip"
        self.payer.save()
        leave_trip(self.trip.pk, self.payer)
        finalize_settlement(trip_id=self.trip.pk, actor=self.captain)
        start_trip(self.trip.pk, self.captain)
        complete_trip(self.trip.pk, self.captain)
        self.assertEqual(self.read(self.payer).status_code, 404)
        result = self.read(self.other).json()
        dashboard = self.client.get(self.report.removesuffix("/report")).json()
        self.assertEqual(result["summary"], dashboard["summary"])
        self.assertEqual(result["settlement"], dashboard["settlement"])
        self.assertEqual(result["settlement"]["transfers"][0]["amount"], "7.51")
        self.assertEqual(result["summary"]["total_amount"], "10.01")
        self.assertEqual(result["expenses"][0]["split_mode"], "PERCENTAGE")
        people = {row["user_id"]: row for row in result["people"]}
        self.assertEqual(set(people), {str(self.captain.id), str(self.payer.id)})
        lead, former = people[str(self.captain.id)], people[str(self.payer.id)]
        self.assertEqual((lead["share_amount"], lead["contributed_amount"], lead["surplus_held"], lead["net_amount"]),
                         ("2.50", "11.51", "1.50", "7.51"))
        self.assertEqual((former["display_name"], former["former"], former["net_amount"]), ("Payer", True, "-7.51"))
        self.assertEqual({uid: row["net_amount"] for uid, row in people.items()},
                         {uid: row["balance"] for uid, row in dashboard["member_balances"].items()})

    def test_only_approved_proposals_count_and_distinct_snapshots_aggregate_by_user(self):
        rejected = self.submit().data
        self.decide(rejected["id"], decision="REJECTED")
        self.submit(request_id=str(uuid4()), title="Pending")
        proposal = self.submit(request_id=str(uuid4()), title="Approved", split_mode="AMOUNT", split_values=[
            {"user_id": str(user.id), "value": value}
            for user, value in [(self.payer, "0"), (self.captain, "90000"), (self.third, "10000")]
        ]).data
        self.assertEqual(self.decide(proposal["id"]).status_code, 200)
        self.payer.display_name = "New name"
        self.payer.save()
        create_expense(trip_id=self.trip.pk, actor=self.captain, title="Bus", total_amount=Decimal("20"),
                       participant_ids=[self.payer.id, self.captain.id])
        result = self.read(self.captain).json()
        self.assertCountEqual([row["title"] for row in result["expenses"]], ["Approved", "Bus"])
        self.assertEqual(result["summary"], {
            "total_amount": "100020", "paid_amount": "100000", "surplus_amount": "0", "missing_amount": "20",
        })
        people = result["people"]
        self.assertEqual(len(people), 3)
        self.assertEqual(sum(Decimal(p["net_amount"]) for p in people), -20)
        payer = next(p for p in people if p["user_id"] == str(self.payer.pk))
        self.assertEqual((payer["display_name"], payer["contributed_amount"], payer["net_amount"]),
                         ("New name", "100000", "99990"))

    def test_number_of_queries_does_not_grow_with_the_number_of_expenses(self):
        def add(count):
            expenses = Expense.objects.bulk_create([
                Expense(trip=self.trip, collector=self.captain, created_by=self.captain,
                        currency_code="VND", title="Ticket", total_amount=11) for _ in range(count)
            ])
            ExpenseParticipant.objects.bulk_create([
                ExpenseParticipant(expense=item, user=self.captain, display_name_snapshot="Captain", share_amount=11)
                for item in expenses
            ])

        add(1)
        with CaptureQueriesContext(connection) as small:
            self.assertEqual(self.read(self.captain).status_code, 200)
        add(249)
        with CaptureQueriesContext(connection) as large:
            data = self.read(self.captain).json()
        self.assertEqual(len(large), len(small))
        self.assertEqual(len(data["expenses"]), 250)
        self.assertEqual(data["people"][0]["share_amount"], "2750")
