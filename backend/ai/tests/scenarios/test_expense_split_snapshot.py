from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from rest_framework.test import APIClient

from ai.agent import runner
from ai.models import AIActionDraft
from expenses.models import Expense, ExpenseLedgerEntry
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import leave_trip, remove_member, transfer_captaincy

from .fixtures import ScenarioCase


class ExpenseSplitSnapshot(ScenarioCase):
    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.captain)
        self.base = f"/api/trips/{self.trip.pk}/ai/action-drafts"
        self.guest = create_completed_user("guest@example.test", "guest", "E50003", display_name="Kim")

    def join(self):
        self.trip.memberships.create(user=self.guest, role=TripRole.MEMBER)

    def prepare(self, **extra):
        args = {"title": "Taxi", "total_amount": "100001", **extra}
        context = self.replay("Add Taxi.", expected_tools=["create_expense"], calls=[("create_expense", args)])
        self.assertNotIn("expense_participants", str(context))
        self.assertNotIn(str(self.membership.pk), str(context))
        return AIActionDraft.objects.get(trip=self.trip, status="READY")

    def confirm_api(self, draft):
        return self.client.post(f"{self.base}/{draft.pk}/confirm")

    def assert_stale(self, draft):
        response = self.confirm_api(draft)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "AI_DRAFT_STALE")
        self.assertIn("regenerate", response.data["detail"])
        self.assertEqual(response.data["draft"]["status"], "FAILED")
        self.assertFalse(response.data["draft"]["can_confirm"])
        self.assertFalse(Expense.objects.exists())
        self.assertFalse(ExpenseLedgerEntry.objects.exists())

    def test_join_requires_new_review_and_explicit_confirmation(self):
        draft = self.prepare()
        self.join()
        self.assert_stale(draft)
        fresh = self.prepare()
        self.assertFalse(Expense.objects.exists())
        self.assertEqual(self.confirm_api(fresh).status_code, 200)
        self.assertEqual(self.confirm_api(fresh).status_code, 200)
        bill = Expense.objects.get()
        self.assertEqual(list(bill.participants.values_list("user_id", "share_amount")), [
            (self.captain.pk, Decimal("33334")), (self.member.pk, Decimal("33334")),
            (self.guest.pk, Decimal("33333")),
        ])
        self.assertEqual(ExpenseLedgerEntry.objects.count(), 1)

    def test_leave_does_not_redistribute_shares(self):
        draft = self.prepare()
        leave_trip(self.trip.pk, self.member)
        self.assert_stale(draft)

    def test_removing_collector_is_stale(self):
        draft = self.prepare(collector_id=str(self.member.pk))
        remove_member(self.trip.pk, self.member.pk, self.captain)
        self.assert_stale(draft)

    def test_rejoin_is_a_new_membership_even_if_order_is_unchanged(self):
        draft = self.prepare()
        leave_trip(self.trip.pk, self.member)
        self.trip.memberships.create(user=self.member, role=TripRole.MEMBER)
        self.assert_stale(draft)

    def test_changed_rounding_order_requires_new_consent(self):
        draft = self.prepare()
        first = self.trip.memberships.get(user=self.captain)
        self.trip.memberships.filter(pk=self.membership.pk).update(joined_at=first.joined_at - timedelta(days=1))
        self.assert_stale(draft)

    def test_trip_currency_and_minor_units_match_the_review(self):
        self.trip.currency_code = "USD"
        self.trip.save(update_fields=["currency_code"])
        draft = self.prepare(total_amount="10.01", currency_code="VND")
        view = self.client.get(f"{self.base}/{draft.pk}").data["draft"]
        self.assertIn("5.01 USD", str(view["display"]))
        self.assertIn("5.00 USD", str(view["display"]))
        self.assertEqual(self.confirm_api(draft).status_code, 200)
        self.assertEqual(list(Expense.objects.get().participants.values_list("share_amount", flat=True)),
                         [Decimal("5.01"), Decimal("5.00")])

    def test_context_survives_a_join_while_waiting_for_the_provider(self):
        build = runner.build_agent_context_bundle
        original = build(trip=self.trip, actor=self.captain)
        self.join()
        with patch.object(runner, "build_agent_context_bundle", return_value=original):
            draft = self.prepare()
        self.assert_stale(draft)

    def test_follow_up_keeps_original_review(self):
        self.replay("Add Taxi.", expected_tools=["create_expense"], calls=[("create_expense", {"title": "Taxi"})])
        draft = self.draft("expense.create", "NEEDS_INFO")
        self.join()
        follow_up = {"draft_id": str(draft.pk), "fields": {"total_amount": "100001"}}
        self.replay("100001 VND", expected_tools=["update_action_draft"], calls=[("update_action_draft", follow_up)])
        ready = self.draft("expense.create")
        self.assertEqual(ready.preconditions, draft.preconditions)
        self.assert_stale(ready)

    def test_legacy_patch_cannot_invent_a_reviewed_group(self):
        self.replay("Add Taxi.", actor=self.member, expected_tools=["create_expense"],
                    calls=[("create_expense", {"title": "Taxi"})])
        draft = self.draft("expense.create", "NEEDS_INFO")
        self.client.force_authenticate(self.member)
        path = f"{self.base}/{draft.pk}"
        current = self.client.get(path).data["draft"]
        self.assertTrue(current["can_edit"])
        self.assertNotIn("captain#E50001", str(current))
        self.assertNotIn("split_unavailable", current["preview"])
        AIActionDraft.objects.filter(pk=draft.pk).update(preconditions={})
        self.assertTrue(self.client.get(path).data["draft"]["preview"]["split_unavailable"])
        self.client.force_authenticate(self.captain)
        response = self.client.patch(path, {"payload": {"total_amount": "100001"}}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["draft"]["preview"]["split_unavailable"])
        self.assert_stale(draft)

    def test_only_the_current_captain_reviews_and_confirms_the_server_split(self):
        draft = self.prepare(
            participant_ids=[str(self.guest.pk)], split_mode="AMOUNT",
            expense_participants=[{"name": "Injected"}], collector_id=str(self.captain.pk),
        )
        transfer_captaincy(
            self.trip.pk, self.captain,
            captain_membership_id=self.trip.memberships.get(user=self.captain).pk,
            target_membership_id=self.membership.pk, trip_updated_at=self.trip.updated_at,
        )
        path = f"{self.base}/{draft.pk}"
        self.assertNotIn("50,001", str(self.client.get(path).data))
        self.assertEqual(self.confirm_api(draft).status_code, 403)
        self.client.force_authenticate(self.member)
        view = self.client.get(path).data["draft"]
        self.assertNotIn("preconditions", view)
        self.assertNotIn(str(self.membership.pk), str(view))
        self.assertNotIn("Injected", str(view))
        self.assertIn("captain#E50001", str(view["display"]))
        self.assertIn("member#E50002", str(view["display"]))
        self.assertIn("50,001 VND", str(view["display"]))
        self.assertIn("50,000 VND", str(view["display"]))
        self.assertEqual(self.confirm_api(draft).status_code, 200)
        bill = Expense.objects.get()
        self.assertEqual((bill.collector, bill.split_mode), (self.captain, "EQUAL"))
        self.assertEqual(list(bill.participants.values_list("share_amount", flat=True)), [50001, 50000])

    def test_invalid_collector_and_unverifiable_snapshot_do_not_create_expenses(self):
        self.assert_stale(self.prepare(collector_id=str(uuid4())))
        for snapshot in ({}, {"expense_participants": []}, {"expense_participants": ["bad"]}):
            with self.subTest(snapshot=snapshot):
                draft = self.prepare()
                AIActionDraft.objects.filter(pk=draft.pk).update(preconditions=snapshot)
                self.assert_stale(draft)
