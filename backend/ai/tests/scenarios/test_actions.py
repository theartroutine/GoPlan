from datetime import timedelta
from decimal import Decimal

from ai.agent.draft_mutations import cancel_action_draft, patch_action_draft
from ai.agent.executor import (
    AIActionDraftForbiddenError,
    AIActionDraftNotReadyError,
    AIActionDraftStaleError,
)
from ai.models import AIActionDraft, AIInteractionErrorCode
from expenses.models import Expense, ExpenseContribution, TripSettlement
from expenses.services import create_expense
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripRole, TripStatus
from trips.services import TripTerminalError, transfer_captaincy

from .fixtures import ScenarioCase


class Money(ScenarioCase):
    def test_custom_split_request_is_not_repaired_to_equal_or_settlement(self):
        self.replay(
            'Tạo chi phí "Taxi" 100.000 VND chia 70% và 30%.',
            expected_tools=["respond_to_user"],
        )

    def test_pay_exact_shares_for_selected_participants_only(self):
        other = create_completed_user("other@example.test", "other", "E50003")
        self.trip.memberships.create(user=other, role=TripRole.MEMBER)
        shares = {self.captain.pk: Decimal("70001"), self.member.pk: Decimal("30002")}
        bill = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("100003"),
            participant_ids=list(shares), split_mode="AMOUNT", split_values=shares,
        )
        args = {"expense_id": str(bill.pk), "scope": "all_participants_paid"}
        context = self.replay(
            "Everyone paid their share of Taxi.", calls=[("set_expense_contribution", args)],
            expected_tools=["set_expense_contribution"],
        )
        row, = context["expenses"]["expenses"]
        self.assertEqual((row["id"], row["split_mode"], row["total_amount"]),
                         (str(bill.pk), "AMOUNT", "100003"))
        draft = self.draft("expense.contribution.set")
        self.assertEqual(draft.payload, args)
        self.assertFalse(ExpenseContribution.objects.exists())
        self.confirm(draft, self.captain)
        self.assertEqual(dict(bill.participants.values_list("user_id", "share_amount")), shares)
        self.assertEqual(dict(ExpenseContribution.objects.values_list("user_id", "amount")), shares)

    def test_unfunded_settlement_stays_open(self):
        create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal(1))
        self.replay("Chốt quyết toán.", expected_tools=["finalize_settlement"])
        self.assertFalse(AIActionDraft.objects.exists())
        self.assertFalse(TripSettlement.objects.exists())


class Approval(ScenarioCase):
    def ready_expense(self):
        self.replay('Tạo chi phí "Vé" 120.003 VND, mình thu.', expected_tools=["create_expense"])
        draft = self.draft("expense.create")
        self.assertEqual(draft.payload, {
            "title": "Vé", "total_amount": "120003", "currency_code": "VND",
            "collector_id": str(self.captain.pk),
        })
        return draft

    def test_only_current_captain_can_apply_once(self):
        draft = self.ready_expense()
        with self.assertRaises(AIActionDraftForbiddenError):
            self.confirm(draft, self.member)
        transfer_captaincy(
            self.trip.pk, self.captain,
            captain_membership_id=self.trip.memberships.get(user=self.captain).pk,
            target_membership_id=self.membership.pk, trip_updated_at=self.trip.updated_at,
        )
        with self.assertRaises(AIActionDraftForbiddenError):
            self.confirm(draft, self.captain)
        self.assertFalse(Expense.objects.exists())
        confirmed = self.confirm(draft, self.member)
        self.assertEqual(confirmed.status, "CONFIRMED")
        self.assertEqual(confirmed.confirmed_by, self.member)
        self.assertEqual(confirmed.requested_by, self.captain)
        self.confirm(draft, self.member)
        bill = Expense.objects.get()
        self.assertEqual((bill.collector, bill.total_amount), (self.captain, Decimal("120003")))

    def test_departed_member_loses_access(self):
        draft = self.ready_expense()
        self.membership.status = MemberStatus.LEFT
        self.membership.save(update_fields=["status"])
        with self.assertRaises(AIActionDraft.DoesNotExist):
            self.confirm(draft, self.member)
        self.assertFalse(Expense.objects.exists())

    def test_terminal_trip_cannot_apply_ready_draft(self):
        draft = self.ready_expense()
        for status in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            with self.subTest(status=status):
                self.trip.status = status
                self.trip.save(update_fields=["status"])
                with self.assertRaises(TripTerminalError):
                    self.confirm(draft, self.captain)
                self.draft("expense.create")
                self.assertFalse(Expense.objects.exists())

    def test_changed_expense_blocks_confirmation(self):
        bill = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Lunch", total_amount=Decimal(50000),
        )
        self.replay(
            "Rename Lunch to Dinner.", expected_tools=["update_expense"],
            calls=[("update_expense", {"expense_id": str(bill.pk), "title": "Dinner"})],
        )
        draft = self.draft("expense.update")
        self.assertEqual(draft.preconditions["target"]["updated_at"], bill.updated_at.isoformat())
        self.assertEqual(draft.payload["title"], "Dinner")
        Expense.objects.filter(pk=bill.pk).update(
            title="Brunch", updated_at=bill.updated_at + timedelta(seconds=1),
        )
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(draft, self.captain)
        bill.refresh_from_db()
        self.assertEqual(bill.title, "Brunch")
        self.draft("expense.update")


class FollowUp(ScenarioCase):
    def test_fill_one_pending_draft_then_cancel(self):
        self.replay('Create expense "Lunch".', expected_tools=["create_expense"])
        draft = self.draft("expense.create", "NEEDS_INFO")
        self.assertEqual([f["name"] for f in draft.missing_fields], ["total_amount"])
        with self.assertRaises(AIActionDraftNotReadyError):
            self.confirm(draft, self.captain)
        args = {"draft_id": str(draft.pk), "fields": {"total_amount": "75000"}}
        context = self.replay(
            "75.000 đồng.", expected_tools=["update_action_draft"],
            calls=[("update_action_draft", args)],
        )
        active, = context["active_drafts"]
        self.assertEqual(active["draft_id"], str(draft.pk))
        self.assertEqual(active["missing_field_names"], ["total_amount"])
        updated = self.draft("expense.create")
        self.assertEqual(updated.pk, draft.pk)
        self.assertEqual(updated.payload["total_amount"], "75000")
        target = dict(draft_id=draft.pk, trip_id=self.trip.pk, actor=self.captain)
        cancel_action_draft(**target)
        with self.assertRaises(AIActionDraftNotReadyError):
            patch_action_draft(**target, patch_payload={"total_amount": "99999"})
        with self.assertRaises(AIActionDraftNotReadyError):
            self.confirm(draft, self.captain)
        context = self.replay("Any open drafts?", expected_tools=["respond_to_user"])
        self.assertEqual(context["active_drafts"], [])
        self.assertEqual(self.draft("expense.create", "CANCELLED").payload, updated.payload)
        self.assertFalse(Expense.objects.exists())

    def test_missing_update_target_rolls_back_the_whole_turn(self):
        self.replay(
            "Add lunch and update the other draft.",
            calls=[
                ("create_expense", {"title": "Lunch"}),
                ("update_action_draft", {"fields": {"total_amount": "1"}}),
            ],
            expected_tools=["create_expense", "update_action_draft"],
            error=AIInteractionErrorCode.TOOL_VALIDATION_FAILED,
        )
        self.assertFalse(AIActionDraft.objects.exists())
