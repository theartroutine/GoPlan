from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from queue import Queue
from threading import Barrier
from time import monotonic, sleep
from unittest.mock import patch

from channels.layers import get_channel_layer
from django.db import connection, connections, transaction
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from ai.agent import handlers, schemas
from ai.agent.executor import AIActionDraftForbiddenError, AIActionDraftStaleError, confirm_action_draft
from ai.tests.test_change_sequences import _create_interaction
from expenses.services import ExpenseLockedError, create_expense, finalize_settlement, reopen_settlement, set_contribution
from expenses.tests.test_participant_selection import make_group
from realtime.trip_tabs import trip_group
from trips.services import leave_trip, transfer_captaincy


class FinancialDraftRaces(TransactionTestCase):
    def setUp(self):
        self.trip, (self.captain, self.member) = make_group(2)
        self.interaction = _create_interaction(trip=self.trip, user=self.captain)

    def assert_rejected_after_commit(self, draft, change, error=AIActionDraftStaleError):
        pid = Queue()

        def confirm():
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT pg_backend_pid()")
                    pid.put(cursor.fetchone()[0])
                return confirm_action_draft(draft_id=draft.pk, trip_id=self.trip.pk, actor=self.captain)
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                change()
                pending = pool.submit(confirm)
                worker = pid.get(timeout=5)
                deadline = monotonic() + 5
                with connection.cursor() as cursor:
                    while monotonic() < deadline:
                        cursor.execute("SELECT pg_backend_pid() = ANY(pg_blocking_pids(%s))", [worker])
                        if cursor.fetchone()[0]:
                            break
                        sleep(0.01)
                    else:
                        self.fail("Confirmation did not wait for the trip transaction.")
            with self.assertRaises(error):
                pending.result(timeout=5)

    def all_paid_draft(self, bill):
        return handlers.set_expense_contribution(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.SetExpenseContributionArgs(expense_id=bill.pk, scope="all_participants_paid"),
        ).draft

    def assert_all_paid(self, bill, actor, result):
        previous = bill.updated_at
        bill.refresh_from_db()
        self.assertGreater(bill.updated_at, previous)
        shares = [(self.captain.pk, Decimal("51")), (self.member.pk, Decimal("50"))]
        rows = list(bill.contributions.all())
        self.assertEqual([(row.user_id, row.amount, row.updated_by_id) for row in rows],
                         [(user_id, amount, actor.pk) for user_id, amount in shares])
        self.assertEqual(result["object_ids"], [str(row.pk) for row in rows])
        events = bill.ledger_entries.filter(event_type="CONTRIBUTION_SET").order_by("created_at")
        self.assertEqual(list(events.values_list("actor_id", "payload")), [
            (actor.pk, {"user_id": str(user_id), "amount": str(amount)}) for user_id, amount in shares
        ])

    def test_all_paid_waits_for_captaincy_transfer_then_only_the_new_captain_can_confirm(self):
        bill = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("101"))
        draft = self.all_paid_draft(bill)

        def hand_over():
            transfer_captaincy(
                self.trip.pk, self.captain, trip_updated_at=self.trip.updated_at,
                captain_membership_id=self.trip.memberships.get(user=self.captain).pk,
                target_membership_id=self.trip.memberships.get(user=self.member).pk,
            )

        self.assert_rejected_after_commit(draft, hand_over, AIActionDraftForbiddenError)
        self.assertFalse(bill.contributions.exists())
        self.assertEqual(bill.ledger_entries.count(), 1)
        confirmed = confirm_action_draft(draft_id=draft.pk, trip_id=self.trip.pk, actor=self.member)
        self.assert_all_paid(bill, self.member, confirmed.result)

    def test_all_paid_waits_for_finalization_and_preserves_the_original_payment(self):
        captain = {"trip_id": self.trip.pk, "actor": self.captain}
        bill = create_expense(**captain, title="Taxi", total_amount=Decimal("101"))
        payment = set_contribution(**captain, expense_id=bill.pk, target_user_id=self.captain.pk, amount=bill.total_amount)
        bill.refresh_from_db()
        version = bill.updated_at
        draft = self.all_paid_draft(bill)

        self.assert_rejected_after_commit(draft, lambda: finalize_settlement(**captain), ExpenseLockedError)

        bill.refresh_from_db()
        self.assertIsNotNone(bill.locked_at)
        self.assertEqual(bill.updated_at, version)
        saved = bill.contributions.get()
        self.assertEqual((saved.pk, saved.amount, saved.updated_at), (payment.pk, payment.amount, payment.updated_at))
        event = bill.ledger_entries.get(event_type="CONTRIBUTION_SET")
        self.assertEqual(event.actor_id, self.captain.pk)
        self.assertEqual(event.payload, {"user_id": str(self.captain.pk), "amount": "101"})

    def test_lost_all_paid_hint_does_not_break_confirmation_retry_or_member_reads(self):
        bill = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("101"))
        draft = self.all_paid_draft(bill)
        base = f"/api/trips/{self.trip.pk}"
        url = f"{base}/ai/action-drafts/{draft.pk}/confirm"
        client = APIClient()
        client.force_authenticate(self.captain)
        with (
            patch.object(get_channel_layer(), "group_send", side_effect=ConnectionError("lost hint")) as send,
            self.assertLogs("django.db.backends.base", level="ERROR"),
        ):
            self.assertEqual(client.post(url).status_code, 200)
            draft.refresh_from_db()
            self.assertEqual(draft.status, "CONFIRMED")
            self.assert_all_paid(bill, self.captain, draft.result)
            version = bill.updated_at
            self.assertEqual(client.post(url).status_code, 200)
            send.assert_awaited_once()

        client.force_authenticate(self.member)
        detail = client.get(f"{base}/expenses/{bill.pk}")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.data["updated_at"], version)
        self.assertEqual(detail.data["paid_amount"], "101")
        self.assertEqual([row["contributed_amount"] for row in detail.data["participants"]], ["51", "50"])
        self.assertEqual(bill.ledger_entries.filter(event_type="CONTRIBUTION_SET").count(), 2)

    def test_all_paid_waits_for_payment_then_rechecks_expense(self):
        captain = {"trip_id": self.trip.pk, "actor": self.captain}
        bill = create_expense(**captain, title="Taxi", total_amount=Decimal("101"))

        def pay():
            set_contribution(**captain, expense_id=bill.pk, target_user_id=self.member.pk, amount=Decimal("7"))

        self.assert_rejected_after_commit(self.all_paid_draft(bill), pay)
        self.assertEqual(bill.contributions.get().amount, Decimal("7"))
        self.assertEqual(bill.ledger_entries.filter(event_type="CONTRIBUTION_SET").count(), 1)

    def test_concurrent_all_paid_retries_publish_once(self):
        bill = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("101"))
        draft = self.all_paid_draft(bill)
        ready = Barrier(2)
        sent = []
        layer = get_channel_layer()
        send = layer.group_send

        # Count successful sends through the configured channel layer, including Redis in CI.
        async def record(group, event):
            await send(group, event)
            sent.append((group, event))

        def confirm():
            try:
                ready.wait(timeout=5)
                return confirm_action_draft(draft_id=draft.pk, trip_id=self.trip.pk, actor=self.captain).result
            finally:
                connections.close_all()

        with patch.object(layer, "group_send", record), ThreadPoolExecutor(max_workers=2) as pool:
            first, second = [pool.submit(confirm) for _ in range(2)]
            result = first.result(timeout=10)
            self.assertEqual(result, second.result(timeout=10))

        self.assert_all_paid(bill, self.captain, result)
        self.assertEqual(sent, [(trip_group(self.trip.pk), {
            "type": "trip_tab_push", "domain": "expenses", "trip_id": str(self.trip.pk),
        })])

    def test_delete_waits_for_payment_then_rechecks_expense(self):
        bill = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("200000"),
        )
        draft = handlers.delete_expense(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.DeleteExpenseArgs(expense_id=bill.pk),
        ).draft

        def pay():
            set_contribution(
                trip_id=self.trip.pk, actor=self.captain, expense_id=bill.pk,
                target_user_id=self.member.pk, amount=Decimal("150000"),
            )

        self.assert_rejected_after_commit(draft, pay)
        self.assertEqual(bill.contributions.get().amount, Decimal("150000"))

    def test_reopen_waits_for_refinalization_then_rechecks_target(self):
        captain = {"trip_id": self.trip.pk, "actor": self.captain}
        bill = create_expense(**captain, title="Taxi", total_amount=Decimal("200000"))
        set_contribution(**captain, expense_id=bill.pk, target_user_id=self.captain.pk, amount=bill.total_amount)
        original = finalize_settlement(**captain)
        draft = handlers.reopen_settlement(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.ReopenSettlementArgs(settlement_id=original.pk),
        ).draft

        def replace():
            reopen_settlement(**captain)
            finalize_settlement(**captain)

        self.assert_rejected_after_commit(draft, replace)
        bill.refresh_from_db()
        self.assertIsNotNone(bill.locked_at)
        self.assertNotEqual(self.trip.settlements.get(status="FINALIZED").pk, original.pk)

    def test_expense_creation_rechecks_the_group_after_a_concurrent_departure(self):
        draft = handlers.create_expense(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.CreateExpenseArgs(title="Taxi", total_amount=Decimal("100001")),
        ).draft
        self.assert_rejected_after_commit(draft, lambda: leave_trip(self.trip.pk, self.member))
        self.assertFalse(self.trip.expenses.exists())
