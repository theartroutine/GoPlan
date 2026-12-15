from __future__ import annotations

import random
from decimal import Decimal

from django.core.cache import cache
from django.db.models import Prefetch
from django.test import TestCase
from rest_framework.test import APITestCase

from accounts.tokens import AccessToken
from expenses.models import Expense, ExpenseContribution, ExpenseParticipant, SettlementTransfer, SplitMode
from expenses.services import (
    _expense_financials,
    build_expense_dashboard,
    expense_rows,
    finalize_settlement,
    list_dashboard_expenses,
    mark_transfer_sent,
    set_contribution,
)
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus


def _auth(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def _legacy_dashboard(trip):
    """The pre-#262 Python sums over every hydrated row, kept as the oracle."""
    expenses = (
        Expense.objects.filter(trip=trip)
        .prefetch_related(
            Prefetch("participants", queryset=ExpenseParticipant.objects.all()),
            Prefetch("contributions", queryset=ExpenseContribution.objects.all()),
        )
        .order_by("-created_at", "-id")
    )
    summary = {key: Decimal("0") for key in ("total_amount", "paid_amount", "surplus_amount", "missing_amount")}
    rows = {}
    balances: dict[str, dict[str, Decimal]] = {}

    def entry(key):
        return balances.setdefault(
            key, {"balance": Decimal("0"), "personal_balance": Decimal("0"), "surplus_held": Decimal("0")},
        )

    for expense in expenses:
        financials = _expense_financials(expense)
        rows[expense.id] = {key: financials[key] for key in ("paid_amount", "surplus_amount", "missing_amount")}
        summary["total_amount"] += expense.total_amount
        for key in ("paid_amount", "surplus_amount", "missing_amount"):
            summary[key] += financials[key]
        for key, balance in financials["balances"].items():
            entry(key)["balance"] += balance
        for key, balance in financials["personal_balances"].items():
            entry(key)["personal_balance"] += balance
        if financials["surplus_amount"] > 0:
            entry(str(expense.collector_id))["surplus_held"] += financials["surplus_amount"]
    return summary, rows, balances


class MixedLedgerMixin:
    def build_mixed_ledger(self, *, currency="USD", seed=262, count=60, outsiders=True):
        rng = random.Random(seed)
        self.captain = create_completed_user(
            f"mix-captain-{seed}@example.com", f"mixcaptain{seed}", "MIX000", display_name="Mix Captain",
        )
        self.trip = Trip.objects.create(
            created_by=self.captain, name="Mixed", destination="Hoi An", start_date="2026-06-01",
            end_date="2026-06-05", currency_code=currency, status=TripStatus.ONGOING,
        )
        self.people = [self.captain] + [
            create_completed_user(
                f"mix-{seed}-{index}@example.com", f"mix{seed}m{index}", f"MIX{index:03d}",
                display_name=f"Mix Member {index}",
            )
            for index in range(1, 8)
        ]
        for person in self.people:
            TripMember.objects.create(
                trip=self.trip, user=person, status=MemberStatus.ACTIVE,
                role=TripRole.CAPTAIN if person == self.captain else TripRole.MEMBER,
            )
        quantum = Decimal("1") if currency == "VND" else Decimal("0.01")
        modes = (SplitMode.EQUAL, SplitMode.PERCENTAGE, SplitMode.AMOUNT)
        for index in range(count):
            group = rng.sample(self.people, rng.randint(1, len(self.people)))
            total = (Decimal(rng.randint(100, 900_000)) * quantum).quantize(quantum)
            expense = Expense.objects.create(
                trip=self.trip, title=f"Bill {index}", description=f"note {index}", total_amount=total,
                split_mode=modes[index % 3], currency_code=currency, collector=group[0], created_by=self.captain,
            )
            remaining = total
            for position, person in enumerate(group):
                share = remaining if position == len(group) - 1 else (total / len(group)).quantize(quantum)
                remaining -= share
                ExpenseParticipant.objects.create(
                    expense=expense, user=person, display_name_snapshot=person.display_name,
                    identify_tag_snapshot=person.identify_tag, share_amount=share,
                )
                kind = rng.choice(("none", "zero", "exact", "partial", "over"))
                if kind == "none":
                    continue
                amount = {
                    "zero": Decimal("0"),
                    "exact": share,
                    "partial": (share / 3).quantize(quantum),
                    "over": share + (Decimal(rng.randint(1, 5000)) * quantum),
                }[kind]
                ExpenseContribution.objects.create(
                    expense=expense, user=person, amount=amount, updated_by=self.captain,
                )
            others = [person for person in self.people if person not in group]
            if outsiders and others and index % 7 == 0:
                # A payment from someone outside the snapshot counts toward the bill only.
                ExpenseContribution.objects.create(
                    expense=expense, user=others[0], amount=Decimal(17) * quantum, updated_by=self.captain,
                )
        # A departed member keeps old shares and contributions in the balances.
        TripMember.objects.filter(trip=self.trip, user=self.people[-1]).update(status=MemberStatus.LEFT)

    def assert_matches_legacy(self, viewer=None):
        summary, rows, balances = _legacy_dashboard(self.trip)
        dashboard = build_expense_dashboard(trip_id=self.trip.id, actor=viewer or self.captain)
        self.assertEqual(dashboard["summary"], summary)
        for amount in dashboard["summary"].values():
            self.assertIsInstance(amount, Decimal)
        self.assertEqual(dashboard["member_balances"], balances)
        listed = expense_rows(list_dashboard_expenses(self.trip))
        self.assertEqual({row["expense"].id: row["financials"] for row in listed}, rows)
        self.assertEqual(dashboard["expense_count"], len(rows))
        missing = sum(1 for row in rows.values() if row["missing_amount"] > 0)
        overfunded = sum(1 for row in rows.values() if row["surplus_amount"] > 0)
        self.assertEqual(dashboard["expense_counts"], {
            "all": len(rows), "attention": missing + overfunded, "missing": missing, "overfunded": overfunded,
        })
        return dashboard


class DashboardTotalsEquivalenceTests(MixedLedgerMixin, TestCase):
    def test_sql_totals_match_python_sums_for_decimal_currency(self):
        self.build_mixed_ledger(currency="USD", seed=262)
        dashboard = self.assert_matches_legacy()
        self.assertGreater(dashboard["summary"]["surplus_amount"], 0)
        self.assertGreater(dashboard["summary"]["missing_amount"], 0)

    def test_sql_totals_match_python_sums_for_whole_unit_currency(self):
        self.build_mixed_ledger(currency="VND", seed=7, count=40)
        self.assert_matches_legacy(viewer=self.people[2])

    def test_empty_trip_returns_decimal_zero_totals(self):
        self.build_mixed_ledger(count=0)
        dashboard = self.assert_matches_legacy()
        self.assertEqual(dashboard["summary"]["total_amount"], Decimal("0"))
        self.assertEqual(dashboard["member_balances"], {})

    def test_finalized_and_settled_trip_matches_python_sums(self):
        self.build_mixed_ledger(currency="USD", seed=31, count=25, outsiders=False)
        # Fund every bill so the captain can finalize, then start paying.
        TripMember.objects.filter(trip=self.trip, user=self.people[-1]).update(status=MemberStatus.ACTIVE)
        for expense in Expense.objects.filter(trip=self.trip):
            financials = _expense_financials(expense)
            if financials["missing_amount"] > 0:
                participant = expense.participants.order_by("created_at", "id").first()
                current = expense.contributions.filter(user=participant.user).first()
                set_contribution(
                    trip_id=self.trip.id, expense_id=expense.id, target_user_id=participant.user_id,
                    actor=self.captain,
                    amount=(current.amount if current else Decimal("0")) + financials["missing_amount"],
                )
        settlement = finalize_settlement(trip_id=self.trip.id, actor=self.captain)
        transfer = SettlementTransfer.objects.filter(settlement=settlement).first()
        if transfer:
            mark_transfer_sent(trip_id=self.trip.id, transfer_id=transfer.id, actor=transfer.payer)
        dashboard = self.assert_matches_legacy()
        self.assertEqual(dashboard["summary"]["missing_amount"], Decimal("0"))
        self.assertEqual(dashboard["settlement"].id, settlement.id)


class DashboardPaginationAPITests(MixedLedgerMixin, APITestCase):
    def setUp(self):
        cache.clear()
        self.build_mixed_ledger(currency="USD", seed=99, count=60)
        self.url = f"/api/trips/{self.trip.id}/expenses"
        self.viewer = self.people[1]

    def test_first_page_keeps_trip_totals_and_counts(self):
        response = self.client.get(self.url, **_auth(self.viewer))

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(len(data["expenses"]), 50)
        self.assertEqual(data["expense_count"], 60)
        self.assertEqual(data["expense_counts"]["all"], 60)
        self.assertIn("cursor=", data["next"])
        legacy_summary, _, _ = _legacy_dashboard(self.trip)
        self.assertEqual(Decimal(data["summary"]["total_amount"]), legacy_summary["total_amount"])
        self.assertEqual(Decimal(data["summary"]["missing_amount"]), legacy_summary["missing_amount"])
        self.assertEqual(response["Cache-Control"], "private, no-store")

    def test_cursor_walks_every_expense_once_in_newest_first_order(self):
        seen = []
        url = f"{self.url}?limit=25"
        while url:
            data = self.client.get(url, **_auth(self.viewer)).json()
            seen.extend(row["id"] for row in data["expenses"])
            url = data["next"] and data["next"].replace("http://testserver", "")
        expected = [str(pk) for pk in Expense.objects.filter(trip=self.trip).order_by("-created_at", "-id")
                    .values_list("id", flat=True)]
        self.assertEqual(seen, expected)

    def test_limit_is_capped(self):
        data = self.client.get(f"{self.url}?limit=1000", **_auth(self.viewer)).json()
        self.assertEqual(len(data["expenses"]), 60)
        self.assertIsNone(data["next"])

    def test_status_filters_and_search_run_over_the_whole_trip(self):
        counts = self.client.get(self.url, **_auth(self.viewer)).json()["expense_counts"]
        for name, expected_status in (
            ("missing", {"UNDERFUNDED"}),
            ("overfunded", {"OVERFUNDED"}),
            ("attention", {"UNDERFUNDED", "OVERFUNDED"}),
        ):
            with self.subTest(filter=name):
                data = self.client.get(f"{self.url}?filter={name}&limit=100", **_auth(self.viewer)).json()
                self.assertEqual(len(data["expenses"]), counts[name])
                self.assertTrue({row["status"] for row in data["expenses"]} <= expected_status)
                # Filters narrow the list only. Totals still cover the trip.
                self.assertEqual(data["expense_count"], 60)

        data = self.client.get(f"{self.url}?q=BILL 1", **_auth(self.viewer)).json()
        self.assertEqual(
            sorted(row["title"] for row in data["expenses"]),
            sorted(f"Bill {index}" for index in range(60) if str(index).startswith("1")),
        )
        tag = self.people[3].identify_tag
        data = self.client.get(f"{self.url}?q={tag}", **_auth(self.viewer)).json()
        self.assertTrue(data["expenses"])
        self.assertTrue(all(row["collector"]["identify_tag"] == tag for row in data["expenses"]))
        self.assertEqual(self.client.get(f"{self.url}?q=%25", **_auth(self.viewer)).json()["expenses"], [])

    def test_invalid_query_and_cursor_are_bad_requests(self):
        self.assertEqual(self.client.get(f"{self.url}?filter=paid", **_auth(self.viewer)).status_code, 400)
        self.assertEqual(self.client.get(f"{self.url}?q={'x' * 101}", **_auth(self.viewer)).status_code, 400)
        response = self.client.get(f"{self.url}?cursor=not-a-cursor", **_auth(self.viewer))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error_code"], "INVALID_CURSOR")


class DashboardETagAPITests(APITestCase):
    def setUp(self):
        cache.clear()
        self.captain = create_completed_user("etag-captain@example.com", "etagcaptain", "ETC001")
        self.member = create_completed_user("etag-member@example.com", "etagmember", "ETM001")
        self.outsider = create_completed_user("etag-outsider@example.com", "etagoutsider", "ETO001")
        self.trip = Trip.objects.create(
            created_by=self.captain, name="ETag", destination="Hue", start_date="2026-06-01",
            end_date="2026-06-05", currency_code="VND", status=TripStatus.ONGOING,
        )
        TripMember.objects.create(trip=self.trip, user=self.captain, role=TripRole.CAPTAIN)
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER)
        self.url = f"/api/trips/{self.trip.id}/expenses"
        created = self.client.post(self.url, {"title": "Taxi", "total_amount": "300000"}, format="json",
                                   **_auth(self.captain))
        self.expense_id = created.json()["id"]

    def get(self, user, etag=None, query=""):
        headers = _auth(user)
        if etag:
            headers["HTTP_IF_NONE_MATCH"] = etag
        return self.client.get(f"{self.url}{query}", **headers)

    def test_unchanged_dashboard_revalidates_with_304(self):
        first = self.get(self.member)
        etag = first["ETag"]
        self.assertTrue(etag.startswith('"'))

        again = self.get(self.member, etag)
        self.assertEqual(again.status_code, 304)
        self.assertEqual(again.content, b"")
        self.assertEqual(again["ETag"], etag)
        self.assertEqual(self.get(self.member, f"W/{etag}").status_code, 304)

    def test_expense_writes_change_the_etag(self):
        etag = self.get(self.member)["ETag"]
        self.client.patch(
            f"{self.url}/{self.expense_id}/contributions/{self.member.id}", {"amount": "150000"}, format="json",
            **_auth(self.captain),
        )
        changed = self.get(self.member, etag)
        self.assertEqual(changed.status_code, 200)
        self.assertNotEqual(changed["ETag"], etag)
        self.assertEqual(changed.json()["summary"]["paid_amount"], "150000")

    def test_viewer_role_query_and_names_are_part_of_the_etag(self):
        member_etag = self.get(self.member)["ETag"]
        self.assertEqual(self.get(self.captain, member_etag).status_code, 200)
        self.assertEqual(self.get(self.member, member_etag, "?filter=missing").status_code, 200)

        # Only the role changes: hand captaincy over and back without any ledger write.
        TripMember.objects.filter(trip=self.trip, user=self.captain).update(role=TripRole.MEMBER)
        TripMember.objects.filter(trip=self.trip, user=self.member).update(role=TripRole.CAPTAIN)
        self.assertEqual(self.get(self.member, member_etag).status_code, 200)
        TripMember.objects.filter(trip=self.trip, user=self.member).update(role=TripRole.MEMBER)
        TripMember.objects.filter(trip=self.trip, user=self.captain).update(role=TripRole.CAPTAIN)
        self.assertEqual(self.get(self.member, member_etag).status_code, 304)

        self.captain.display_name = "Renamed Captain"
        self.captain.save()
        renamed = self.get(self.member, member_etag)
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json()["expenses"][0]["collector"]["display_name"], "Renamed Captain")

    def test_non_member_cannot_probe_with_if_none_match(self):
        etag = self.get(self.member)["ETag"]
        for value in (etag, "*"):
            with self.subTest(value=value):
                response = self.get(self.outsider, value)
                self.assertEqual(response.status_code, 404)
                self.assertNotIn("ETag", response)
