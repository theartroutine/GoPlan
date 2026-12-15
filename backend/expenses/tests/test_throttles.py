import time
from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle, SimpleRateThrottle

from expenses.services import create_expense
from expenses.tests.test_proposals import ProposalFixtures


class FakeClock:
    """Throttle timer that tests advance instead of sleeping."""

    def __init__(self):
        self.now = time.time()

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class ExpenseThrottleTests(ProposalFixtures, APITestCase):
    def setUp(self):
        super().setUp()
        cache.clear()
        self.addCleanup(cache.clear)
        self.clock = FakeClock()
        clock_patch = patch.object(SimpleRateThrottle, "timer", self.clock)
        clock_patch.start()
        self.addCleanup(clock_patch.stop)
        self.expenses = f"/api/trips/{self.trip.id}/expenses"
        self.client.force_authenticate(self.captain)

    def create(self, index):
        return self.client.post(self.expenses, {"title": f"Receipt {index}", "total_amount": "1000"}, format="json")

    def test_hour_of_dashboard_reads_does_not_block_saves_and_write_burst_is_limited(self):
        # Production rates: a member who keeps the tab open refetches after
        # every hint from other people's writes for a whole hour.
        for _ in range(121):
            self.assertEqual(self.client.get(self.expenses).status_code, 200)
            self.clock.advance(29)
        self.assertEqual(self.create(0).status_code, 201)

        # The write budget still caps a burst of saves within the hour.
        for index in range(1, 120):
            self.clock.advance(2)
            self.assertEqual(self.create(index).status_code, 201)
        self.clock.advance(2)
        self.assertEqual(self.create(120).status_code, 429)
        self.assertEqual(self.client.get(self.expenses).status_code, 200)

    def test_dashboard_read_burst_is_still_limited(self):
        for _ in range(30):
            self.assertEqual(self.client.get(self.expenses).status_code, 200)
        self.assertEqual(self.client.get(self.expenses).status_code, 429)
        self.assertEqual(self.create(0).status_code, 201)
        self.clock.advance(60)
        self.assertEqual(self.client.get(self.expenses).status_code, 200)

    def test_detail_reads_and_changes_use_separate_buckets(self):
        expense = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Hotel", total_amount=Decimal(1000))
        detail = f"{self.expenses}/{expense.pk}"
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "expenses_detail": "1/hour", "expenses_change": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            self.assertEqual(self.client.get(detail).status_code, 200)
            self.assertEqual(self.client.get(detail).status_code, 429)
            self.assertEqual(self.client.patch(detail, {"title": "Inn"}, format="json").status_code, 200)
            self.assertEqual(self.client.delete(detail).status_code, 429)

    def test_proposal_reads_and_submissions_use_separate_buckets(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "expense_proposals": "1/hour", "expense_proposal_submit": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            self.client.force_authenticate(self.payer)
            self.assertEqual(self.client.get(self.url).status_code, 200)
            self.assertEqual(self.client.get(self.url).status_code, 429)
            self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 201)
            self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 429)
