from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from queue import Queue
from threading import Barrier
from time import monotonic, sleep
from unittest.mock import patch

from channels.layers import get_channel_layer
from django.db import connection, connections, transaction
from django.test import TransactionTestCase

from ai.agent import handlers, schemas
from ai.agent.executor import AIActionDraftStaleError, confirm_action_draft
from ai.tests.test_change_sequences import _create_interaction
from expenses.services import create_expense, finalize_settlement, reopen_settlement, set_contribution
from expenses.tests.test_participant_selection import make_group
from realtime.trip_tabs import trip_group
from trips.services import leave_trip


class FinancialDraftRaces(TransactionTestCase):
    def setUp(self):
        self.trip, (self.captain, self.member) = make_group(2)
        self.interaction = _create_interaction(trip=self.trip, user=self.captain)

    def assert_stale_after_commit(self, draft, change):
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
            with self.assertRaises(AIActionDraftStaleError):
                pending.result(timeout=5)

    def all_paid_draft(self, bill):
        return handlers.set_expense_contribution(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.SetExpenseContributionArgs(expense_id=bill.pk, scope="all_participants_paid"),
        ).draft

    def test_all_paid_waits_for_payment_then_rechecks_expense(self):
        captain = {"trip_id": self.trip.pk, "actor": self.captain}
        bill = create_expense(**captain, title="Taxi", total_amount=Decimal("101"))

        def pay():
            set_contribution(**captain, expense_id=bill.pk, target_user_id=self.member.pk, amount=Decimal("7"))

        self.assert_stale_after_commit(self.all_paid_draft(bill), pay)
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
            self.assertEqual(first.result(timeout=10), second.result(timeout=10))

        self.assertEqual(bill.contributions.count(), 2)
        self.assertEqual(bill.ledger_entries.filter(event_type="CONTRIBUTION_SET").count(), 2)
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

        self.assert_stale_after_commit(draft, pay)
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

        self.assert_stale_after_commit(draft, replace)
        bill.refresh_from_db()
        self.assertIsNotNone(bill.locked_at)
        self.assertNotEqual(self.trip.settlements.get(status="FINALIZED").pk, original.pk)

    def test_expense_creation_rechecks_the_group_after_a_concurrent_departure(self):
        draft = handlers.create_expense(
            trip=self.trip, actor=self.captain, interaction=self.interaction,
            args=schemas.CreateExpenseArgs(title="Taxi", total_amount=Decimal("100001")),
        ).draft
        self.assert_stale_after_commit(draft, lambda: leave_trip(self.trip.pk, self.member))
        self.assertFalse(self.trip.expenses.exists())
