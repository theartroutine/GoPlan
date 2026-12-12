from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import AsyncMock, patch

from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from expenses.services import (
    confirm_transfer_received, finalize_settlement, mark_transfer_sent, reopen_settlement,
)
from expenses.tests.test_proposals import ProposalFixtures


class ExpenseHintTests(ProposalFixtures, TransactionTestCase):
    def setUp(self):
        self.client = APIClient()
        super().setUp()
        layer = self.enterContext(patch("realtime.trip_tabs.get_channel_layer"))
        self.send = layer.return_value.group_send = AsyncMock()

    def test_only_approved_expenses_invalidate_the_shared_ledger(self):
        proposal = self.submit()
        self.assertEqual(proposal.status_code, 201)
        self.assertEqual(self.decide(proposal.data["id"], "REJECTED").status_code, 200)
        self.send.assert_not_awaited()

        approved = self.submit(request_id="a1a09f01-0000-4000-9012-000000000001")
        self.assertEqual(self.decide(approved.data["id"]).status_code, 200)
        self.assertTrue(self.send.await_count)
        for call in self.send.await_args_list:
            self.assertEqual(call.args[1], {
                "type": "trip_tab_push", "domain": "expenses", "trip_id": str(self.trip.pk),
            })

    def test_concurrent_payment_retries_only_publish_one_transition(self):
        self.fund_trip()
        self.send.reset_mock()
        captain = {"trip_id": self.trip.pk, "actor": self.captain}
        finalize_settlement(**captain)
        reopen_settlement(**captain)
        settlement = finalize_settlement(**captain)
        self.assertEqual(self.send.await_count, 3)
        transfer = settlement.transfers.first()
        payer = transfer.payer
        ready = Barrier(2)

        def send_payment():
            try:
                ready.wait(timeout=5)
                mark_transfer_sent(trip_id=self.trip.pk, transfer_id=transfer.pk, actor=payer)
            finally:
                connections.close_all()

        self.send.reset_mock()
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [pool.submit(send_payment) for _ in range(2)]
            for result in requests:
                result.result(timeout=10)
        self.send.assert_awaited_once()
        for _ in range(2):
            confirm_transfer_received(trip_id=self.trip.pk, transfer_id=transfer.pk, actor=transfer.recipient)
        self.assertEqual(self.send.await_count, 2)
