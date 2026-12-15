from __future__ import annotations

import os
import time
from decimal import Decimal

from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from accounts.tokens import AccessToken
from expenses.models import (
    Expense,
    ExpenseContribution,
    ExpenseLedgerEntry,
    ExpenseLedgerEventType,
    ExpenseParticipant,
    SplitMode,
)
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus


def build_large_ledger(*, members=20, expenses=500, prefix="perf"):
    captain = create_completed_user(
        f"{prefix}-captain@example.com", f"{prefix}captain", "PRF000", display_name="Perf Captain",
    )
    trip = Trip.objects.create(
        created_by=captain, name="Perf Trip", destination="Hue", start_date="2026-06-01",
        end_date="2026-06-05", currency_code="VND", status=TripStatus.ONGOING,
    )
    users = [captain] + [
        create_completed_user(
            f"{prefix}-m{index}@example.com", f"{prefix}m{index}", f"PRF{index:03d}",
            display_name=f"Perf Member {index}",
        )
        for index in range(1, members)
    ]
    TripMember.objects.bulk_create([
        TripMember(
            trip=trip, user=user, status=MemberStatus.ACTIVE,
            role=TripRole.CAPTAIN if user == captain else TripRole.MEMBER,
        )
        for user in users
    ])
    modes = (SplitMode.EQUAL, SplitMode.PERCENTAGE, SplitMode.AMOUNT)
    rows = Expense.objects.bulk_create([
        Expense(
            trip=trip, title=f"Expense {index}", description="", total_amount=Decimal(20000 + index * 1000),
            split_mode=modes[index % 3], currency_code="VND", collector=users[index % members], created_by=captain,
        )
        for index in range(expenses)
    ])
    participants, contributions = [], []
    for index, expense in enumerate(rows):
        share = expense.total_amount / members
        for user in users:
            participants.append(ExpenseParticipant(
                expense=expense, user=user, display_name_snapshot=user.display_name,
                identify_tag_snapshot=user.identify_tag, share_amount=share,
            ))
            # Mix underfunded, funded and overfunded rows.
            paid = share * Decimal(("0", "1", "1.5")[index % 3])
            contributions.append(ExpenseContribution(expense=expense, user=user, amount=paid, updated_by=captain))
    ExpenseParticipant.objects.bulk_create(participants, batch_size=2000)
    ExpenseContribution.objects.bulk_create(contributions, batch_size=2000)
    # The history the service writes alongside: one create and one payment entry per row.
    ExpenseLedgerEntry.objects.bulk_create([
        ExpenseLedgerEntry(trip=trip, expense=expense, actor=captain, event_type=ExpenseLedgerEventType.EXPENSE_CREATED)
        for expense in rows
    ] + [
        ExpenseLedgerEntry(
            trip=trip, expense_id=row.expense_id, actor=captain, event_type=ExpenseLedgerEventType.CONTRIBUTION_SET,
        )
        for row in contributions
    ], batch_size=2000)
    return trip, captain, users


class ExpenseDashboardPerformanceTests(APITestCase):
    """500 expenses x 20 members. Set GOPLAN_PERF_REPORT=1 to print timings."""

    @classmethod
    def setUpTestData(cls):
        cls.trip, cls.captain, cls.users = build_large_ledger()

    def setUp(self):
        cache.clear()
        self.url = f"/api/trips/{self.trip.id}/expenses"
        self.auth = {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(self.users[5])}"}

    def test_dashboard_query_count_does_not_grow_with_the_ledger(self):
        # Auth user, membership, version, page, totals, member balances, held surplus, settlement.
        with self.assertNumQueries(8):
            response = self.client.get(self.url, **self.auth)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data["expenses"]), 50)
        self.assertEqual(response.data["expense_count"], 500)

        # An unchanged refetch skips totals, rows and settlement entirely.
        with self.assertNumQueries(3):
            revalidated = self.client.get(self.url, HTTP_IF_NONE_MATCH=response["ETag"], **self.auth)
        self.assertEqual(revalidated.status_code, 304)

        if os.environ.get("GOPLAN_PERF_REPORT"):
            self._report(response["ETag"])

    def _report(self, etag):
        for label, extra in (("200", {}), ("304", {"HTTP_IF_NONE_MATCH": etag})):
            timings = []
            for _ in range(7):
                cache.clear()
                with CaptureQueriesContext(connection) as queries:
                    started = time.perf_counter()
                    response = self.client.get(self.url, **self.auth, **extra)
                    timings.append(time.perf_counter() - started)
            timings.sort()
            print(
                f"\n[perf] status={label} queries={len(queries)} median_ms={timings[3] * 1000:.1f} "
                f"bytes={len(response.content)}"
            )
