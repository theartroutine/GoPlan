from decimal import Decimal

from rest_framework.test import APITestCase

from expenses.models import Expense, ExpenseLedgerEventType
from expenses.services import set_contribution
from expenses.tests.test_flexible_splits import split
from expenses.tests.test_participant_selection import make_group
from trips.models import TripMember, TripRole
from trips.services import leave_trip, remove_member


class DepartedParticipantEditTests(APITestCase):
    """Saved former participants may stay in an edited group; new ones must be active."""

    def setUp(self):
        self.trip, self.users = make_group(5)
        self.captain, self.payer, self.joiner, self.dropped, self.outsider = self.users
        self.a, self.b, self.c, self.d, self.e = [str(user.pk) for user in self.users]
        self.url = f"/api/trips/{self.trip.pk}/expenses"
        self.client.force_authenticate(self.captain)
        created = self.client.post(self.url, {
            "title": "Bill", "total_amount": "70001", "participant_ids": [self.a, self.b, self.d],
            "collector_id": self.b,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.expense = Expense.objects.get()
        self.detail_url = f"{self.url}/{self.expense.pk}"
        set_contribution(trip_id=self.trip.pk, expense_id=self.expense.pk, actor=self.captain,
                         target_user_id=self.payer.pk, amount=Decimal("35000"))
        leave_trip(self.trip.pk, self.payer)
        remove_member(self.trip.pk, self.dropped.pk, self.captain)
        remove_member(self.trip.pk, self.outsider.pk, self.captain)
        # A later profile rename must not reach the saved snapshot.
        self.payer.display_name = "Renamed Payer"
        self.payer.save(update_fields=["display_name"])

    def detail(self):
        return self.client.get(self.detail_url).json()

    def edit(self, ids, **data):
        current = self.detail()
        return self.client.patch(self.detail_url, {
            "participant_ids": ids,
            "check_participant_order": True,
            "expected_participant_ids": [p["user_id"] for p in current["participants"]],
            "expected_updated_at": current["updated_at"],
            **data,
        }, format="json")

    def test_adding_an_active_member_keeps_the_departed_payer_and_collector(self):
        saved = self.edit([self.a, self.c, self.b, self.d])
        self.assertEqual(saved.status_code, 200, saved.data)
        rows = saved.data["participants"]
        self.assertEqual([p["user_id"] for p in rows], [self.a, self.c, self.b, self.d])
        # Matches the web preview: the extra unit goes to the first active member.
        self.assertEqual([p["share_amount"] for p in rows], ["17501", "17500", "17500", "17500"])
        self.assertEqual(saved.data["collector"]["id"], self.b)
        payer = rows[2]
        self.assertEqual((payer["display_name"], payer["contributed_amount"]), ("Rider 1", "35000"))
        self.assertEqual(rows[1]["display_name"], "Rider 2")
        change = self.expense.ledger_entries.filter(event_type=ExpenseLedgerEventType.EXPENSE_UPDATED).get().payload
        self.assertEqual(change["previous_participant_ids"], [self.a, self.b, self.d])
        self.assertEqual(change["participant_ids"], [self.a, self.c, self.b, self.d])

        # Dropping a former member without a payment works once, and they cannot return.
        dropped = self.edit([self.a, self.c, self.b])
        self.assertEqual(dropped.status_code, 200, dropped.data)
        self.assertEqual([p["share_amount"] for p in dropped.data["participants"]], ["23334", "23334", "23333"])
        self.assertEqual(self.edit([self.a, self.c, self.b, self.d]).status_code, 400)
        dropped_payer = self.edit([self.a, self.c], collector_id=self.a)
        self.assertEqual(dropped_payer.status_code, 409)
        self.assertTrue(dropped_payer.data["detail"].startswith("Keep participants who have contributed"))
        self.assertEqual([p["user_id"] for p in self.detail()["participants"]], [self.a, self.c, self.b])

    def test_returning_participant_uses_active_order_and_keeps_saved_identity(self):
        TripMember.objects.create(trip=self.trip, user=self.dropped, role=TripRole.MEMBER)
        self.dropped.display_name = "Renamed Rider"
        self.dropped.save(update_fields=["display_name"])
        self.assertEqual(self.edit([self.a, self.c, self.b, self.d]).status_code, 409)
        ids = [self.a, self.c, self.d, self.b]
        saved = self.edit(ids)
        self.assertEqual(saved.status_code, 200, saved.data)
        rows = saved.data["participants"]
        self.assertEqual([row["user_id"] for row in rows], ids)
        self.assertEqual(rows[2]["display_name"], "Rider 3")
        self.assertEqual(self.expense.ledger_entries.first().payload["participant_ids"], ids)

    def test_custom_shares_can_include_the_retained_former_member(self):
        ids = [self.a, self.c, self.b, self.d]
        saved = self.edit(ids, **split("AMOUNT", ids, ["10001", "25000", "35000", "0"]))
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data["split_mode"], "AMOUNT")
        self.assertEqual([p["share_amount"] for p in saved.data["participants"]], ["10001", "25000", "35000", "0"])

    def test_rejected_edits_leave_the_saved_group_untouched(self):
        before = self.detail()
        for ids, extra, status, detail in [
            # Former members follow the active ones.
            ([self.a, self.b, self.c, self.d], {}, 409, "The group changed"),
            # The payer must stay, even with an active collector.
            ([self.a, self.c, self.d], {"collector_id": self.a}, 409, "Keep participants who have contributed"),
            # A former member outside the saved group.
            ([self.a, self.c, self.b, self.d, self.e], {}, 400, "Select only active trip members"),
        ]:
            with self.subTest(ids=ids):
                response = self.edit(ids, **extra)
                self.assertEqual(response.status_code, status)
                self.assertTrue(response.data["detail"].startswith(detail), response.data)
        self.assertEqual(self.detail(), before)
        # A former member cannot become the collector.
        self.assertEqual(self.edit([self.a, self.c, self.b, self.d], collector_id=self.d).status_code, 400)

    def test_new_expenses_still_require_active_members(self):
        response = self.client.post(self.url, {
            "title": "Later", "total_amount": "10000", "participant_ids": [self.a, self.b],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Expense.objects.count(), 1)
