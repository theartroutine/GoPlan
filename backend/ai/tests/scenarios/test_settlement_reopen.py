from decimal import Decimal

from rest_framework.test import APIClient

from ai.models import AIActionDraft
from expenses.models import ExpenseLedgerEntry, TripSettlement
from expenses.services import create_expense, finalize_settlement, set_contribution
from trips.services import create_trip

from .fixtures import ScenarioCase


class SettlementReopen(ScenarioCase):
    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.captain)
        self.base = f"/api/trips/{self.trip.pk}"
        self.bill = self.fund(self.trip)
        self.original = self.direct("finalize")

    def fund(self, trip):
        bill = create_expense(
            trip_id=trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("200000"),
        )
        set_contribution(
            trip_id=trip.pk, expense_id=bill.pk, actor=self.captain,
            target_user_id=self.captain.pk, amount=bill.total_amount,
        )
        return bill

    def direct(self, action):
        response = self.client.post(f"{self.base}/settlement/{action}")
        self.assertEqual(response.status_code, 200)
        return response.data["id"]

    def prepare(self, settlement_id):
        args = {"settlement_id": settlement_id}
        self.replay("Reopen the settlement.", calls=[("reopen_settlement", args)],
                    expected_tools=["reopen_settlement"])
        draft = AIActionDraft.objects.get(trip=self.trip, status="READY")
        self.assertEqual(draft.action_type, "settlement.reopen")
        self.assertEqual(draft.payload, args)
        return draft

    def confirm_api(self, draft):
        return self.client.post(f"{self.base}/ai/action-drafts/{draft.pk}/confirm")

    def financial_state(self):
        self.bill.refresh_from_db()
        return (
            self.bill.locked_at,
            list(TripSettlement.objects.values_list("pk", "status", "reopened_by_id", "reopened_at")),
            list(TripSettlement.objects.values_list(
                "transfers__pk", "transfers__payer_marked_sent_at", "transfers__recipient_confirmed_at",
            )),
            list(ExpenseLedgerEntry.objects.values_list("pk", flat=True)),
        )

    def assert_stale(self, draft):
        before = self.financial_state()
        response = self.confirm_api(draft)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "AI_DRAFT_STALE")
        self.assertIn("regenerate", response.data["detail"])
        self.assertEqual(response.data["draft"]["status"], "FAILED")
        self.assertFalse(response.data["draft"]["can_confirm"])
        self.assertEqual(self.financial_state(), before)

    def test_old_draft_cannot_reopen_replacement_but_new_draft_can(self):
        old = self.prepare(self.original)
        self.assertEqual(self.direct("reopen"), self.original)
        replacement = self.direct("finalize")
        self.assertNotEqual(replacement, self.original)
        self.assert_stale(old)
        self.assertIsNotNone(self.bill.locked_at)
        self.assertEqual(TripSettlement.objects.get(pk=replacement).status, "FINALIZED")

        current = self.prepare(replacement)
        response = self.confirm_api(current)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["draft"]["result"]["object_id"], replacement)
        self.bill.refresh_from_db()
        self.assertIsNone(self.bill.locked_at)
        self.assertEqual(TripSettlement.objects.get(pk=replacement).status, "REOPENED")
        self.assertEqual(ExpenseLedgerEntry.objects.filter(event_type="SETTLEMENT_REOPENED").count(), 2)

        self.direct("finalize")
        before = self.financial_state()
        self.assertEqual(self.confirm_api(current).data["draft"]["result"]["object_id"], replacement)
        self.assertEqual(self.financial_state(), before)

    def test_no_active_settlement_is_stale(self):
        draft = self.prepare(self.original)
        self.direct("reopen")
        self.assert_stale(draft)

    def test_missing_and_malformed_legacy_targets_do_not_default_to_active(self):
        for payload in ({}, {"settlement_id": None}, {"settlement_id": "invalid"}, {"settlement_id": []}):
            with self.subTest(payload=payload):
                draft = self.prepare(self.original)
                draft.payload = payload
                draft.save(update_fields=["payload"])
                self.assert_stale(draft)

    def test_another_trip_cannot_supply_the_target(self):
        other = create_trip(
            captain=self.captain, name="Other", destination="Tokyo",
            start_date=self.trip.start_date, end_date=self.trip.end_date,
        )
        self.fund(other)
        foreign = finalize_settlement(trip_id=other.pk, actor=self.captain)
        self.assert_stale(self.prepare(str(foreign.pk)))

    def test_member_cannot_confirm_and_payer_activity_blocks_captain(self):
        draft = self.prepare(self.original)
        transfer = TripSettlement.objects.get(pk=self.original).transfers.get()
        url = f"{self.base}/settlement/transfers/{transfer.pk}"
        self.assertEqual(self.client.post(f"{url}/sent").status_code, 403)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.confirm_api(draft).status_code, 403)
        self.assertEqual(self.client.post(f"{url}/sent").status_code, 200)
        self.assertEqual(self.client.post(f"{url}/received").status_code, 403)
        self.client.force_authenticate(self.captain)
        self.assertEqual(self.client.post(f"{url}/received").status_code, 200)
        before = self.financial_state()
        response = self.confirm_api(draft)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_TRANSFER_ACTIVITY")
        self.assertEqual(self.financial_state(), before)
