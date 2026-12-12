from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from rest_framework.test import APIClient

from ai.models import AIActionDraft
from expenses.models import Expense, ExpenseContribution, ExpenseLedgerEntry
from expenses.proposals import decide_proposal, submit_proposal
from expenses.services import create_expense

from .fixtures import ScenarioCase


class ContributionVersions(ScenarioCase):
    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.captain)
        self.base = f"/api/trips/{self.trip.pk}"
        self.bill = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("200000"),
            split_mode="AMOUNT", split_values={self.captain.pk: Decimal("50000"), self.member.pk: Decimal("150000")},
        )
        self.payment = {"user_id": str(self.member.pk), "amount": "100000"}

    def prepare(self, tool, **fields):
        args = {"expense_id": str(self.bill.pk), **fields}
        self.replay("Change Taxi.", calls=[(tool, args)], expected_tools=[tool])
        draft = AIActionDraft.objects.get(trip=self.trip, status="READY")
        self.assertEqual(draft.preconditions["target"]["updated_at"], self.bill.updated_at.isoformat())
        return draft

    def pay(self, amount):
        response = self.client.patch(
            f"{self.base}/expenses/{self.bill.pk}/contributions/{self.member.pk}",
            {"amount": amount}, format="json",
        )
        self.assertEqual(response.status_code, 200)

    def confirm_api(self, draft):
        return self.client.post(f"{self.base}/ai/action-drafts/{draft.pk}/confirm")

    def assert_payment_protected(self, draft):
        self.pay("150000")
        ledger = list(ExpenseLedgerEntry.objects.values_list("pk", flat=True))
        response = self.confirm_api(draft)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "AI_DRAFT_STALE")
        self.assertIn("regenerate", response.data["detail"])
        self.assertEqual(response.data["draft"]["status"], "FAILED")
        self.assertFalse(response.data["draft"]["can_confirm"])
        self.bill.refresh_from_db()
        self.assertEqual(self.bill.title, "Taxi")
        self.assertEqual(self.bill.contributions.get().amount, Decimal("150000"))
        self.assertEqual(list(ExpenseLedgerEntry.objects.values_list("pk", flat=True)), ledger)

    def test_rest_payment_blocks_older_contribution_and_fresh_confirmation_runs_once(self):
        self.assert_payment_protected(self.prepare("set_expense_contribution", contributions=[self.payment]))
        fresh = self.prepare("set_expense_contribution", contributions=[self.payment])
        self.assertEqual(self.confirm_api(fresh).status_code, 200)
        self.assertEqual(self.confirm_api(fresh).status_code, 200)
        self.assertEqual(self.bill.contributions.get().amount, Decimal("100000"))
        self.assertEqual(self.bill.ledger_entries.filter(event_type="CONTRIBUTION_SET").count(), 2)
        self.assertGreater(Expense.objects.get().updated_at, self.bill.updated_at)

    def test_rest_payment_blocks_older_delete(self):
        self.assert_payment_protected(self.prepare("delete_expense"))

    def test_zero_only_advances_the_version_when_clearing_a_payment(self):
        self.pay("0")
        self.assertEqual(Expense.objects.get().updated_at, self.bill.updated_at)
        self.pay("150000")
        self.bill.refresh_from_db()
        self.pay("0")
        self.assertGreater(Expense.objects.get().updated_at, self.bill.updated_at)
        self.assertEqual(self.bill.contributions.get().amount, Decimal("0"))

    def test_edit_in_same_clock_tick_cannot_restore_a_pre_payment_version(self):
        draft = self.prepare("delete_expense")
        with patch("django.utils.timezone.now", return_value=self.bill.updated_at):
            self.pay("150000")
            paid = Expense.objects.get().updated_at
            self.assertGreater(paid, self.bill.updated_at)
            response = self.client.patch(
                f"{self.base}/expenses/{self.bill.pk}", {"title": "Car"}, format="json",
            )
            self.assertEqual(response.status_code, 200)
        self.assertEqual(self.confirm_api(draft).status_code, 409)
        self.assertGreater(Expense.objects.get().updated_at, paid)
        self.assertEqual(self.bill.contributions.get().amount, Decimal("150000"))

    def test_rest_correction_blocks_older_update(self):
        self.pay("50000")
        self.bill.refresh_from_db()
        self.assert_payment_protected(self.prepare("update_expense", title="Bus"))

    def test_unchanged_payment_preserves_review_and_all_paid_uses_saved_shares(self):
        self.pay("100000")
        self.bill.refresh_from_db()
        draft = self.prepare("set_expense_contribution", scope="all_participants_paid")
        self.pay("100000")
        self.assertEqual(Expense.objects.get().updated_at, self.bill.updated_at)
        self.assertEqual(self.confirm_api(draft).status_code, 200)
        self.assertGreater(Expense.objects.get().updated_at, self.bill.updated_at)
        self.assertEqual(dict(self.bill.contributions.values_list("user_id", "amount")),
                         {self.captain.pk: Decimal("50000"), self.member.pk: Decimal("150000")})

    def test_failed_batch_rolls_back_payment_version_ledger_and_refresh(self):
        draft = self.prepare("set_expense_contribution", contributions=[
            self.payment, {"user_id": str(uuid4()), "amount": "50000"},
        ])
        with self.captureOnCommitCallbacks() as callbacks:
            response = self.confirm_api(draft)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["error_code"], "CONTRIBUTION_USER_NOT_PARTICIPANT")
        self.assertFalse(ExpenseContribution.objects.exists())
        self.assertEqual(Expense.objects.get().updated_at, self.bill.updated_at)
        self.assertEqual(self.bill.ledger_entries.count(), 1)
        self.assertEqual(callbacks, [])

    def test_approved_proposal_includes_payment_in_expense_version(self):
        proposal = submit_proposal(
            trip_id=self.trip.pk, actor=self.member, request_id=uuid4(), title="Lunch",
            description="", currency_code="VND", total_amount=Decimal("80000"),
            participant_ids=[self.captain.pk, self.member.pk],
        )
        approved = decide_proposal(
            trip_id=self.trip.pk, proposal_id=proposal.pk, actor=self.captain, decision="APPROVED",
        )
        expense = Expense.objects.get(pk=approved.expense_id)
        self.assertEqual(expense.contributions.get().amount, Decimal("80000"))
        self.assertGreaterEqual(expense.updated_at, expense.contributions.get().updated_at)
