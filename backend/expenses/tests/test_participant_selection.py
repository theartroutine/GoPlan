from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from queue import Queue
from time import monotonic, sleep
from unittest.mock import patch

from django.db import connection, connections, transaction
from django.test import TransactionTestCase
from rest_framework.test import APITestCase

from accounts.models import User
from expenses.models import Expense
from expenses.services import (
    ExpenseServiceError,
    _selected_members,
    create_expense,
    finalize_settlement,
    set_contribution,
)
from expenses.tests.test_expense_api import _make_trip
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripMember, TripRole, TripStatus
from trips.services import leave_trip


def make_group(size):
    users = [
        create_completed_user(f"rider{i}@example.test", f"rider{i}", f"TAX00{i}", display_name=f"Rider {i}")
        for i in range(size)
    ]
    trip = _make_trip(users[0])
    for i, user in enumerate(users):
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER if i else TripRole.CAPTAIN)
    return trip, users


class ParticipantSelectionTests(APITestCase):
    def setUp(self):
        self.trip, self.users = make_group(6)
        self.captain = self.users[0]
        self.ids = [str(user.id) for user in self.users]
        self.url = f"/api/trips/{self.trip.id}/expenses"
        self.client.force_authenticate(self.captain)

    def post(self, **fields):
        return self.client.post(self.url, {"title": "Taxi", "total_amount": "100000", **fields}, format="json")

    def test_subset_loads_only_selected_members_and_users(self):
        with (
            patch.object(TripMember, "from_db", wraps=TripMember.from_db) as memberships,
            patch.object(User, "from_db", wraps=User.from_db) as users,
            self.assertNumQueries(1),
        ):
            members = _selected_members(self.trip, [self.ids[5], self.ids[1]])
            self.assertEqual(
                [(m.user_id, m.user.display_name, m.user.identify_tag) for m in members],
                [(u.id, u.display_name, u.identify_tag) for u in (self.users[1], self.users[5])],
            )
        self.assertEqual(memberships.call_count, 2)
        self.assertEqual(users.call_count, 2)

    def test_subset_excludes_captain_and_only_riders_settle(self):
        riders = self.ids[1:4]
        response = self.post(participant_ids=riders[::-1], collector_id=riders[1])
        self.assertEqual(response.status_code, 201)
        expense = Expense.objects.get()
        self.assertEqual(expense.ledger_entries.get().payload["participant_ids"], riders)
        url = f"{self.url}/{expense.id}"
        rows = self.client.get(url).data["participants"]
        self.assertEqual([row["user_id"] for row in rows], riders)
        self.assertEqual([row["share_amount"] for row in rows], ["33334", "33333", "33333"])
        rejected = self.client.patch(f"{url}/contributions/{self.captain.id}", {"amount": "1"}, format="json")
        self.assertEqual(rejected.status_code, 409)
        set_contribution(trip_id=self.trip.id, expense_id=expense.id, actor=self.captain,
                         target_user_id=riders[0], amount=Decimal("100000"))
        dashboard = self.client.get(self.url).data
        self.assertEqual(dashboard["summary"]["paid_amount"], "100000")
        self.assertEqual(dashboard["my_balance"]["balance"], "0")
        self.assertEqual(set(dashboard["member_balances"]), set(riders))
        settlement = finalize_settlement(trip_id=self.trip.id, actor=self.captain)
        self.assertCountEqual(
            list(settlement.transfers.values_list("payer_id", "recipient_id", "amount")),
            [(user.id, self.users[1].id, Decimal("33333")) for user in self.users[2:4]],
        )
        self.assertEqual(self.client.patch(url, {"participant_ids": self.ids}, format="json").status_code, 409)
        self.assertEqual(self.post(participant_ids=self.ids).status_code, 409)

    def test_omitted_and_explicit_all_match_and_solo_is_valid(self):
        for fields in ({}, {"participant_ids": self.ids[::-1]}, {"participant_ids": [self.ids[0]]}):
            response = self.post(**fields)
            self.assertEqual(response.status_code, 201)
            rows = self.client.get(f"{self.url}/{response.data['id']}").data["participants"]
            expected = self.ids[:1] if len(fields.get("participant_ids", [])) == 1 else self.ids
            self.assertEqual([row["user_id"] for row in rows], expected)
            self.assertEqual(sum(int(row["share_amount"]) for row in rows), 100000)

    def test_invalid_selections_cannot_fall_back_to_everyone(self):
        outsider = create_completed_user("other@example.test", "other", "TAX999")
        TripMember.objects.create(trip=_make_trip(outsider), user=outsider, role=TripRole.CAPTAIN)
        self.trip.memberships.filter(user=self.users[2]).update(status=MemberStatus.REMOVED)
        captain = self.ids[0]
        membership_id = str(self.trip.memberships.get(user=self.captain).id)
        for ids in (None, [], captain, ["bad"], [captain, captain], [captain, membership_id],
                    [captain, self.ids[2]], [captain, str(outsider.id)], [self.ids[1]]):
            with self.subTest(ids=ids):
                self.assertEqual(self.post(participant_ids=ids).status_code, 400)
        self.client.force_authenticate(self.users[1])
        self.assertEqual(self.post(participant_ids=self.ids[:2]).status_code, 403)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.post(participant_ids=self.ids[:2]).status_code, 404)
        self.assertFalse(Expense.objects.exists())

    def test_service_rejects_invalid_explicit_ids_and_uses_canonical_cent_order(self):
        self.trip.currency_code = "USD"
        self.trip.save()
        params = dict(trip_id=self.trip.id, actor=self.captain, title="Taxi", total_amount=Decimal("10.01"))
        for ids in (None, [], [self.captain.id, self.ids[0]], [self.users[1].id]):
            with self.assertRaises(ExpenseServiceError):
                create_expense(**params, participant_ids=ids)
        for ids in (self.ids[:3], [user.id for user in reversed(self.users[:3])]):
            expense = create_expense(**params, participant_ids=ids)
            self.assertEqual(list(expense.participants.values_list("share_amount", flat=True)),
                             [Decimal("3.34"), Decimal("3.34"), Decimal("3.33")])

    def test_group_only_edit_keeps_zero_record_and_audits_new_split(self):
        self.post(participant_ids=self.ids[:2])
        expense = Expense.objects.get()
        url = f"{self.url}/{expense.id}"
        zero = set_contribution(trip_id=self.trip.id, expense_id=expense.id, actor=self.captain,
                                target_user_id=self.users[1].id, amount=Decimal("0"))
        for ids in (None, [], self.ids[:1] * 2):
            self.assertEqual(self.client.patch(url, {"participant_ids": ids}, format="json").status_code, 400)
        self.client.force_authenticate(self.users[1])
        self.assertEqual(self.client.patch(url, {"participant_ids": self.ids}, format="json").status_code, 403)
        self.client.force_authenticate(self.captain)
        response = self.client.patch(url, {"participant_ids": self.ids[:1]}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(expense.contributions.get().pk, zero.pk)
        self.assertEqual(expense.participants.get().share_amount, 100000)
        change = expense.ledger_entries.first().payload
        self.assertEqual(change["previous_participant_ids"], self.ids[:2])
        self.assertEqual(change["participant_ids"], self.ids[:1])

    def test_edit_preserves_snapshot_and_protects_contributions_and_stale_writes(self):
        self.post(participant_ids=self.ids[1:3], collector_id=self.ids[1])
        expense = Expense.objects.get()
        url = f"{self.url}/{expense.id}"

        def edit(**data):
            return self.client.patch(url, data, format="json")

        self.trip.memberships.filter(user=self.users[1]).update(status=MemberStatus.LEFT)
        original = list(expense.participants.values_list("pk", flat=True))
        saved = edit(title="Ride", total_amount="11", expected_participant_ids=self.ids[1:3])
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(list(expense.participants.values_list("pk", flat=True)), original)
        self.assertEqual([p["share_amount"] for p in saved.data["participants"]], ["6", "5"])
        # A saved former participant may stay, but another former member cannot join.
        self.trip.memberships.filter(user=self.users[4]).update(status=MemberStatus.LEFT)
        self.assertEqual(edit(participant_ids=[self.ids[2], self.ids[4], self.ids[1]]).status_code, 400)
        self.assertEqual(edit(participant_ids=[self.ids[2]]).status_code, 409)
        set_contribution(trip_id=self.trip.id, expense_id=expense.id, actor=self.captain,
                         target_user_id=self.ids[2], amount=Decimal("10"))
        rejected = edit(participant_ids=self.ids[:1], collector_id=self.ids[0], total_amount="100")
        self.assertEqual(rejected.status_code, 409)
        expense.refresh_from_db()
        self.assertEqual(expense.total_amount, 11)
        self.assertEqual(expense.contributions.get().amount, 10)
        changed = edit(participant_ids=[self.ids[2], self.ids[0]], collector_id=self.ids[0])
        self.assertEqual(changed.status_code, 200)
        self.assertEqual([p["share_amount"] for p in changed.data["participants"]], ["6", "5"])
        self.assertEqual(changed.data["participants"][1]["contributed_amount"], "10")
        self.assertEqual(edit(expected_participant_ids=self.ids[1:3], title="Stale").status_code, 409)
        self.assertEqual(edit(total_amount="13").data["participants"][0]["share_amount"], "7")
        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        self.assertEqual(edit(participant_ids=self.ids[2:4]).status_code, 409)


class ParticipantRaceTests(TransactionTestCase):
    def test_create_rechecks_membership_after_leave_commits(self):
        trip, (captain, guest) = make_group(2)
        pid = Queue()

        def submit():
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT pg_backend_pid()")
                    pid.put(cursor.fetchone()[0])
                create_expense(trip_id=trip.id, actor=captain, title="Taxi",
                               total_amount=Decimal("11"), participant_ids=[captain.id, guest.id])
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                leave_trip(trip.id, guest)
                pending = pool.submit(submit)
                worker = pid.get(timeout=5)
                deadline = monotonic() + 5
                with connection.cursor() as cursor:
                    while monotonic() < deadline:
                        cursor.execute("SELECT pg_backend_pid() = ANY(pg_blocking_pids(%s))", [worker])
                        if cursor.fetchone()[0]:
                            break
                        sleep(0.01)
                    else:
                        self.fail("Expense creation did not wait for the trip lock.")
            with self.assertRaises(ExpenseServiceError):
                pending.result(timeout=5)
        self.assertFalse(Expense.objects.exists())
