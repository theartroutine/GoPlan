from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from pydantic import ValidationError
from rest_framework.test import APIClient

from ai.agent.executor import AIActionDraftStaleError
from ai.agent.schemas import CreateExpenseArgs, CreateTimelineActivityArgs, PlaceArgs, UpdateExpenseArgs
from ai.models import AIActionDraft
from expenses.models import Expense, ExpenseLedgerEntry
from expenses.proposal_serializers import SubmitProposalSerializer
from expenses.serializers import CreateExpenseSerializer, UpdateExpenseSerializer
from expenses.services import create_expense

from .fixtures import ScenarioCase

TITLE = "John's vé " + "ế" * 109 + "🚕"
LONG = TITLE + "x"


class ExpenseTitles(ScenarioCase):
    def test_rest_and_tool_boundaries(self):
        for schema, serializer, extra in (
            (CreateExpenseArgs, CreateExpenseSerializer, {"total_amount": "50000"}),
            (UpdateExpenseArgs, UpdateExpenseSerializer, {"expense_id": uuid4()}),
        ):
            for title in (LONG, " \t ", "a" * 119 + "e\u0301"):
                with self.subTest(schema=schema, length=len(title)):
                    data = {**extra, "title": title}
                    self.assertFalse(serializer(data=data).is_valid())
                    with self.assertRaises(ValidationError):
                        schema.model_validate(data)
            data = {**extra, "title": f"  {TITLE}\u00a0"}
            rest = serializer(data=data)
            self.assertTrue(rest.is_valid(), rest.errors)
            self.assertEqual(rest.validated_data["title"], TITLE)
            self.assertEqual(schema.model_validate(data).title, TITLE)
        proposal = dict(request_id=uuid4(), participant_ids=[self.captain.id],
                        total_amount="50000", currency_code="VND")
        self.assertFalse(SubmitProposalSerializer(data={**proposal, "title": LONG}).is_valid())
        self.assertTrue(SubmitProposalSerializer(data={**proposal, "title": TITLE}).is_valid())
        self.assertEqual(CreateTimelineActivityArgs(title="a" * 200).title, "a" * 200)
        self.assertEqual(PlaceArgs(provider="here", provider_id="p", title="b" * 200).title, "b" * 200)

    def test_repaired_create_and_chat_correction_write_once(self):
        self.replay(f'Tạo chi phí "{LONG}" 50.000 VND, mình thu.', expected_tools=["create_expense"])
        self.assertIn("tên khoản chi từ 1 đến 120", self.last_reply)
        draft = self.draft("expense.create", "NEEDS_INFO")
        self.assertEqual([f["name"] for f in draft.missing_fields], ["title"])
        self.assertEqual(draft.payload["total_amount"], "50000")
        self.assertEqual(draft.payload["collector_id"], str(self.captain.id))
        for title in (LONG, f"  {TITLE}  "):
            args = {"draft_id": str(draft.pk), "fields": {"title": title}}
            self.replay("Sửa tên khoản chi.", expected_tools=["update_action_draft"],
                        calls=[("update_action_draft", args)])
            if title == LONG:
                self.assertIn("tên khoản chi từ 1 đến 120", self.last_reply)
                self.assertEqual(self.draft("expense.create", "NEEDS_INFO").payload, draft.payload)
        ready = self.draft("expense.create")
        self.assertEqual(ready.pk, draft.pk)
        self.assertEqual(ready.payload["title"], TITLE)
        self.assertFalse(Expense.objects.exists())
        self.confirm(ready, self.captain)
        self.confirm(ready, self.captain)
        bill = Expense.objects.get()
        self.assertEqual((bill.title, bill.total_amount), (TITLE, Decimal(50000)))
        self.assertEqual(bill.ledger_entries.count(), 1)

    def test_repair_keeps_the_name_separate_from_a_quoted_note(self):
        self.replay("Tạo khoản chi 'James' taxi' 50000 VND, mình thu, ghi chú 'Ra sân bay'.",
                    expected_tools=["create_expense"])
        draft = self.draft("expense.create")
        self.assertEqual(draft.payload["title"], "James' taxi")
        self.assertEqual(draft.payload["total_amount"], "50000")
        self.assertEqual(draft.payload["collector_id"], str(self.captain.id))

    def test_correction_uses_request_language_outside_the_title(self):
        self.replay(f'Create expense “Vé hoạt động {LONG}” 50000 VND.', expected_tools=["create_expense"])
        self.assertIn("expense name of 1 to 120", self.last_reply)
        self.draft("expense.create", "NEEDS_INFO")

    def test_generated_update_card_keeps_other_fields_and_target_version(self):
        bill = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal(10))
        args = {"expense_id": str(bill.pk), "title": LONG, "total_amount": "50000"}
        self.replay("Update the expense name and amount.", expected_tools=["update_expense"],
                    calls=[("update_expense", args)])
        self.assertIn("expense name of 1 to 120", self.last_reply)
        draft = self.draft("expense.update", "NEEDS_INFO")
        client = APIClient()
        client.force_authenticate(self.captain)
        path = f"/api/trips/{self.trip.pk}/ai/action-drafts/{draft.pk}"
        response = client.patch(path, {"payload": {"title": LONG}}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("120", response.data["field_errors"]["title"])
        Expense.objects.filter(pk=bill.pk).update(title="Bus", updated_at=bill.updated_at + timedelta(seconds=1))
        response = client.patch(path, {"payload": {"title": f" {TITLE} "}}, format="json")
        self.assertEqual(response.status_code, 200)
        ready = self.draft("expense.update")
        self.assertEqual(ready.payload["title"], TITLE)
        self.assertEqual(ready.payload["total_amount"], "50000")
        self.assertEqual(ready.preconditions, draft.preconditions)
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(ready, self.captain)
        bill.refresh_from_db()
        self.assertEqual((bill.title, bill.total_amount), ("Bus", Decimal(10)))

    def test_legacy_ready_title_rejected_before_execution(self):
        self.replay('Create expense "Taxi" 50000 VND.', expected_tools=["create_expense"])
        draft = self.draft("expense.create")
        AIActionDraft.objects.filter(pk=draft.pk).update(payload={**draft.payload, "title": LONG})
        client = APIClient()
        client.force_authenticate(self.captain)
        response = client.post(f"/api/trips/{self.trip.pk}/ai/action-drafts/{draft.pk}/confirm")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "AI_DRAFT_NOT_READY")
        self.assertIn("120", response.data["detail"])
        self.assertFalse(Expense.objects.exists())
        self.assertFalse(ExpenseLedgerEntry.objects.exists())
