from __future__ import annotations

from decimal import Decimal
from functools import partial
from uuid import uuid4

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from expenses.models import Expense, ExpenseLedgerEntry, ExpenseLedgerEventType, SettlementTransfer
from expenses.services import create_expense, set_contribution
from test_helpers import auth_headers as _auth, create_bare_trip, create_completed_user
from trips.models import MemberStatus, TripMember, TripRole, TripStatus


_make_trip = partial(create_bare_trip, name="Settlement API Trip", destination="Da Lat")


class SettlementAPITests(APITestCase):
    def setUp(self):
        self.captain = create_completed_user(
            "settlement-captain@example.com",
            "settlementcaptain",
            "SCA001",
            display_name="Captain E",
        )
        self.member_a = create_completed_user(
            "settlement-member-a@example.com",
            "settlementmembera",
            "SMA001",
            display_name="Member A",
        )
        self.member_c = create_completed_user(
            "settlement-member-c@example.com",
            "settlementmemberc",
            "SMC001",
            display_name="Member C",
        )
        self.trip = _make_trip(self.captain)
        TripMember.objects.create(
            trip=self.trip,
            user=self.captain,
            role=TripRole.CAPTAIN,
            status=MemberStatus.ACTIVE,
        )
        TripMember.objects.create(
            trip=self.trip,
            user=self.member_a,
            role=TripRole.MEMBER,
            status=MemberStatus.ACTIVE,
        )
        TripMember.objects.create(
            trip=self.trip,
            user=self.member_c,
            role=TripRole.MEMBER,
            status=MemberStatus.ACTIVE,
        )
        self.expense = create_expense(
            trip_id=self.trip.id,
            actor=self.captain,
            title="Shared Booking",
            total_amount=Decimal("900000"),
        )
        set_contribution(
            trip_id=self.trip.id,
            expense_id=self.expense.id,
            target_user_id=self.member_c.id,
            actor=self.captain,
            amount=Decimal("900000"),
        )
        ExpenseLedgerEntry.objects.all().delete()

    def _finalize_url(self):
        return f"/api/trips/{self.trip.id}/settlement/finalize"

    def _reopen_url(self):
        return f"/api/trips/{self.trip.id}/settlement/reopen"

    def _sent_url(self, transfer):
        return f"/api/trips/{self.trip.id}/settlement/transfers/{transfer.id}/sent"

    def _received_url(self, transfer):
        return f"/api/trips/{self.trip.id}/settlement/transfers/{transfer.id}/received"

    def _finalize(self):
        return self.client.post(self._finalize_url(), {}, format="json", **_auth(self.captain))

    def test_finalize_creates_transfer_and_locks_expense(self):
        response = self._finalize()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["status"], "FINALIZED")
        self.assertEqual(len(response.data["transfers"]), 2)
        self.expense.refresh_from_db()
        self.assertIsNotNone(self.expense.locked_at)

        transfers = {
            (str(transfer.payer_id), str(transfer.recipient_id), transfer.amount)
            for transfer in SettlementTransfer.objects.all()
        }
        self.assertEqual(
            transfers,
            {
                (str(self.member_a.id), str(self.member_c.id), Decimal("300000")),
                (str(self.captain.id), str(self.member_c.id), Decimal("300000")),
            },
        )
        self.assertTrue(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED,
                actor=self.captain,
            ).exists()
        )

    def test_finalize_refuses_a_single_payment_above_the_transfer_limit(self):
        # The captain pays three maximum expenses shared with Member A, so Member A
        # owes about 1.5 trillion in one payment, above the 999,999,999,999.99 limit.
        for title in ["Villa", "Yacht", "Jet"]:
            expense = create_expense(
                trip_id=self.trip.id, actor=self.captain, title=title, total_amount=Decimal("999999999999"),
                participant_ids=[self.captain.id, self.member_a.id],
            )
            set_contribution(
                trip_id=self.trip.id, expense_id=expense.id, target_user_id=self.captain.id,
                actor=self.captain, amount=Decimal("999999999999"),
            )

        response = self._finalize()

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_TRANSFER_TOO_LARGE")
        self.assertFalse(self.trip.settlements.exists())
        self.assertFalse(Expense.objects.filter(trip=self.trip, locked_at__isnull=False).exists())

    def test_payer_marks_sent_and_recipient_confirms_received(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        sent_response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )
        received_response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )

        self.assertEqual(sent_response.status_code, 200)
        self.assertEqual(received_response.status_code, 200)
        transfer.refresh_from_db()
        self.assertIsNotNone(transfer.payer_marked_sent_at)
        self.assertIsNotNone(transfer.recipient_confirmed_at)
        self.assertTrue(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.TRANSFER_MARKED_SENT,
                actor=self.member_a,
            ).exists()
        )
        self.assertTrue(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.TRANSFER_CONFIRMED_RECEIVED,
                actor=self.member_c,
            ).exists()
        )

    def test_recipient_cannot_confirm_received_before_payer_marks_sent(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "TRANSFER_NOT_SENT")
        transfer.refresh_from_db()
        self.assertIsNone(transfer.recipient_confirmed_at)
        self.assertFalse(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.TRANSFER_CONFIRMED_RECEIVED,
            ).exists()
        )

    def test_non_recipient_cannot_confirm_received(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )

        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["error_code"], "NOT_TRANSFER_RECIPIENT")

    def test_non_payer_cannot_mark_sent(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )

        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["error_code"], "NOT_TRANSFER_PAYER")

    def test_outsider_cannot_probe_trip_with_unknown_transfer_actions(self):
        self._finalize()
        outsider = create_completed_user(
            "settlement-outsider@example.com",
            "settlementoutsider",
            "SOU001",
            display_name="Outsider",
        )
        unknown_transfer_id = uuid4()
        transfer_action_urls = [
            f"/api/trips/{self.trip.id}/settlement/transfers/{unknown_transfer_id}/sent",
            f"/api/trips/{self.trip.id}/settlement/transfers/{unknown_transfer_id}/received",
        ]

        for url in transfer_action_urls:
            with self.subTest(url=url):
                response = self.client.post(
                    url,
                    {},
                    format="json",
                    **_auth(outsider),
                )

                self.assertEqual(response.status_code, 404)
                self.assertEqual(response.data["error_code"], "TRIP_NOT_FOUND")

    def test_captain_cannot_confirm_someone_elses_receipt(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["error_code"], "NOT_TRANSFER_RECIPIENT")

    def test_finalize_twice_returns_conflict(self):
        first_response = self._finalize()
        second_response = self._finalize()

        self.assertEqual(first_response.status_code, 200)
        self.assertEqual(second_response.status_code, 409)
        self.assertEqual(second_response.data["error_code"], "SETTLEMENT_ALREADY_FINALIZED")

    def test_completed_trip_blocks_settlement_finalize(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])

        response = self._finalize()

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "TRIP_TERMINAL")

    def test_completed_trip_blocks_settlement_reopen(self):
        finalize_response = self._finalize()
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])

        response = self.client.post(
            self._reopen_url(),
            {},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(finalize_response.status_code, 200)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "TRIP_TERMINAL")

    def test_create_expense_after_finalize_returns_conflict_without_creating_expense(self):
        self._finalize()

        response = self.client.post(
            f"/api/trips/{self.trip.id}/expenses",
            {"title": "Late Booking", "total_amount": "300000"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_ALREADY_FINALIZED")
        self.assertEqual(Expense.objects.count(), 1)

    def test_contribution_cannot_be_changed_after_finalize(self):
        self._finalize()
        contribution_url = (
            f"/api/trips/{self.trip.id}/expenses/{self.expense.id}/contributions/"
            f"{self.member_a.id}"
        )

        response = self.client.patch(
            contribution_url,
            {"amount": "300000"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "EXPENSE_LOCKED")

    def test_reopen_unlocks_expenses_and_old_transfer_actions_return_not_found(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        reopen_response = self.client.post(
            self._reopen_url(),
            {},
            format="json",
            **_auth(self.captain),
        )
        sent_response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )

        self.assertEqual(reopen_response.status_code, 200)
        self.assertEqual(reopen_response.data["status"], "REOPENED")
        self.expense.refresh_from_db()
        self.assertIsNone(self.expense.locked_at)
        self.assertEqual(sent_response.status_code, 404)
        self.assertEqual(sent_response.data["error_code"], "TRANSFER_NOT_FOUND")
        self.assertTrue(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.SETTLEMENT_REOPENED,
                actor=self.captain,
            ).exists()
        )

    def test_captain_can_refinalize_after_reopen(self):
        first_response = self._finalize()
        self.client.post(
            self._reopen_url(),
            {},
            format="json",
            **_auth(self.captain),
        )

        second_response = self._finalize()

        self.assertEqual(first_response.status_code, 200)
        self.assertEqual(second_response.status_code, 200)
        self.assertEqual(second_response.data["status"], "FINALIZED")
        self.assertEqual(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED,
                actor=self.captain,
            ).count(),
            2,
        )

    def test_finalize_underfunded_trip_returns_specific_conflict(self):
        Expense.objects.all().delete()
        create_expense(
            trip_id=self.trip.id,
            actor=self.captain,
            title="Unpaid booking",
            total_amount=Decimal("900000"),
        )

        response = self.client.post(
            self._finalize_url(),
            {},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_UNDERFUNDED")
        self.assertIn("900000", response.data["detail"])

    def test_finalize_empty_trip_returns_specific_conflict(self):
        empty_captain = create_completed_user(
            "settlement-empty-captain@example.com",
            "settlementempty",
            "SEM001",
            display_name="Empty Captain",
        )
        empty_trip = _make_trip(empty_captain, name="Empty Settlement Trip")
        TripMember.objects.create(
            trip=empty_trip,
            user=empty_captain,
            role=TripRole.CAPTAIN,
            status=MemberStatus.ACTIVE,
        )

        response = self.client.post(
            f"/api/trips/{empty_trip.id}/settlement/finalize",
            {},
            format="json",
            **_auth(empty_captain),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_EMPTY")
        self.assertFalse(SettlementTransfer.objects.filter(settlement__trip=empty_trip).exists())

    def test_my_payments_after_departure_and_removal_without_trip_access(self):
        for user, status in [(self.member_a, MemberStatus.LEFT), (self.member_c, MemberStatus.REMOVED)]:
            TripMember.objects.filter(trip=self.trip, user=user).update(status=status)
        self.assertEqual(self._finalize().status_code, 200)
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        for user in (self.member_a, self.member_c):
            for suffix in ("", "/expenses", "/timeline"):
                response = self.client.get(f"/api/trips/{self.trip.id}{suffix}", **_auth(user))
                self.assertEqual(response.status_code, 404)

        response = self.client.get("/api/payments/", **_auth(self.member_a))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"], [{
            "trip_id": str(self.trip.id),
            "trip_name": self.trip.name,
            "currency_code": "VND",
            "id": str(transfer.id),
            "payer": {"id": str(self.member_a.id), "display_name": "Member A",
                      "identify_tag": self.member_a.identify_tag},
            "recipient": {"id": str(self.member_c.id), "display_name": "Member C",
                          "identify_tag": self.member_c.identify_tag},
            "amount": "300000",
            "payer_marked_sent_at": None,
            "recipient_confirmed_at": None,
        }])
        self.assertEqual(self.client.post(self._sent_url(transfer), **_auth(self.member_a)).status_code, 200)
        incoming = self.client.get("/api/payments/", **_auth(self.member_c)).data["results"]
        self.assertEqual(len(incoming), 2)
        sent = next(row for row in incoming if row["id"] == str(transfer.id))
        self.assertIsNotNone(sent["payer_marked_sent_at"])
        self.assertIsNone(sent["recipient_confirmed_at"])
        received = self.client.post(self._received_url(transfer), **_auth(self.member_c))
        self.assertEqual(received.status_code, 200)
        confirmed = self.client.get("/api/payments/", **_auth(self.member_a)).data["results"]
        self.assertIsNotNone(confirmed[0]["recipient_confirmed_at"])
        self.assertEqual(TripMember.objects.filter(trip=self.trip, status=MemberStatus.ACTIVE).count(), 1)

    def test_my_payments_requires_auth_and_scopes_pages_to_active_transfers(self):
        self.assertEqual(self._finalize().status_code, 200)
        self.assertEqual(self.client.get("/api/payments/").status_code, 401)
        outsider = create_completed_user("other@example.com", "otheruser", "OTH001")
        spoof = self.client.get(f"/api/payments/?user_id={self.member_c.id}", **_auth(outsider))
        self.assertEqual(spoof.data["count"], 0)
        self.assertEqual(spoof.data["results"], [])

        ids = []
        for offset in (0, 1):
            response = self.client.get(f"/api/payments/?limit=1&offset={offset}", **_auth(self.member_c))
            self.assertEqual(response.data["count"], 2)
            self.assertEqual(len(response.data["results"]), 1)
            ids.append(response.data["results"][0]["id"])
        self.assertCountEqual(ids, [str(t.id) for t in SettlementTransfer.objects.all()])
        captain = self.client.get("/api/payments/", **_auth(self.captain))
        self.assertEqual(captain.data["count"], 1)
        self.assertEqual(self.client.post(self._reopen_url(), **_auth(self.captain)).status_code, 200)
        self.assertEqual(self.client.get("/api/payments/", **_auth(self.member_c)).data["count"], 0)
        self.assertEqual(self._finalize().status_code, 200)
        current = self.client.get("/api/payments/", **_auth(self.member_c)).data["results"]
        self.assertEqual(len(current), 2)
        self.assertTrue(all(row["id"] not in ids for row in current))

    def test_my_payments_pages_break_ties_without_loading_private_profile_fields(self):
        self.assertEqual(self._finalize().status_code, 200)
        transfers = list(SettlementTransfer.objects.order_by("-id"))
        SettlementTransfer.objects.update(created_at=transfers[0].created_at)
        # A newer transfer in the same settlement must not consume a page slot.
        SettlementTransfer.objects.create(
            settlement_id=transfers[0].settlement_id,
            payer=self.captain,
            recipient=self.member_a,
            amount=Decimal("1000"),
        )
        self.client.force_authenticate(self.member_c)

        with CaptureQueriesContext(connection) as queries:
            first = self.client.get("/api/payments/?limit=1").json()
            second = self.client.get(first["next"]).json()

        self.assertEqual(first["count"], 2)
        self.assertIsNone(first["previous"])
        self.assertEqual(first["next"], "http://testserver/api/payments/?limit=1&offset=1")
        self.assertEqual(second["previous"], "http://testserver/api/payments/?limit=1")
        self.assertIsNone(second["next"])
        self.assertEqual(
            [page["results"][0]["id"] for page in (first, second)],
            [str(transfer.id) for transfer in transfers],
        )
        self.assertEqual(len(queries), 4)  # One count and one detail query per page.
        for query in queries.captured_queries[1::2]:
            self.assertIn(" IN (SELECT ", query["sql"])
            self.assertNotIn('"password"', query["sql"])
            self.assertNotIn('"email"', query["sql"])

    def test_departed_payer_can_mark_finalized_transfer_sent(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)
        TripMember.objects.filter(trip=self.trip, user=self.member_a).update(
            status=MemberStatus.LEFT,
        )

        response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )

        self.assertEqual(response.status_code, 200)
        transfer.refresh_from_db()
        self.assertIsNotNone(transfer.payer_marked_sent_at)

    def test_departed_recipient_can_confirm_finalized_transfer_received(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)
        self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )
        TripMember.objects.filter(trip=self.trip, user=self.member_c).update(
            status=MemberStatus.LEFT,
        )

        response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )

        self.assertEqual(response.status_code, 200)
        transfer.refresh_from_db()
        self.assertIsNotNone(transfer.recipient_confirmed_at)

    def test_non_captain_cannot_finalize_or_reopen(self):
        finalize_response = self.client.post(
            self._finalize_url(),
            {},
            format="json",
            **_auth(self.member_a),
        )
        self._finalize()
        reopen_response = self.client.post(
            self._reopen_url(),
            {},
            format="json",
            **_auth(self.member_a),
        )

        self.assertEqual(finalize_response.status_code, 403)
        self.assertEqual(finalize_response.data["error_code"], "NOT_CAPTAIN")
        self.assertEqual(reopen_response.status_code, 403)
        self.assertEqual(reopen_response.data["error_code"], "NOT_CAPTAIN")

    def test_reopen_without_finalized_settlement_returns_conflict(self):
        response = self.client.post(
            self._reopen_url(),
            {},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["error_code"], "SETTLEMENT_NOT_FINALIZED")

    def test_finalize_single_member_funded_trip_creates_empty_settlement(self):
        solo_captain = create_completed_user(
            "settlement-solo-captain@example.com",
            "settlementsolo",
            "SSO001",
            display_name="Solo Captain",
        )
        solo_trip = _make_trip(solo_captain, name="Solo Settlement Trip")
        TripMember.objects.create(
            trip=solo_trip,
            user=solo_captain,
            role=TripRole.CAPTAIN,
            status=MemberStatus.ACTIVE,
        )
        solo_expense = create_expense(
            trip_id=solo_trip.id,
            actor=solo_captain,
            title="Solo booking",
            total_amount=Decimal("300000"),
        )
        set_contribution(
            trip_id=solo_trip.id,
            expense_id=solo_expense.id,
            target_user_id=solo_captain.id,
            actor=solo_captain,
            amount=Decimal("300000"),
        )

        response = self.client.post(
            f"/api/trips/{solo_trip.id}/settlement/finalize",
            {},
            format="json",
            **_auth(solo_captain),
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["transfers"], [])

        reopened = self.client.post(
            f"/api/trips/{solo_trip.id}/settlement/reopen", **_auth(solo_captain)
        )
        self.assertEqual(reopened.status_code, 200)
        solo_expense.refresh_from_db()
        self.assertIsNone(solo_expense.locked_at)

    def test_mark_transfer_sent_is_idempotent(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)

        first_response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )
        transfer.refresh_from_db()
        first_marked_at = transfer.payer_marked_sent_at

        second_response = self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )
        transfer.refresh_from_db()

        self.assertEqual(first_response.status_code, 200)
        self.assertEqual(second_response.status_code, 200)
        self.assertEqual(transfer.payer_marked_sent_at, first_marked_at)
        self.assertEqual(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.TRANSFER_MARKED_SENT,
            ).count(),
            1,
        )

    def test_confirm_transfer_received_is_idempotent(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)
        self.client.post(
            self._sent_url(transfer),
            {},
            format="json",
            **_auth(self.member_a),
        )

        first_response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )
        transfer.refresh_from_db()
        first_confirmed_at = transfer.recipient_confirmed_at

        second_response = self.client.post(
            self._received_url(transfer),
            {},
            format="json",
            **_auth(self.member_c),
        )
        transfer.refresh_from_db()

        self.assertEqual(first_response.status_code, 200)
        self.assertEqual(second_response.status_code, 200)
        self.assertEqual(transfer.recipient_confirmed_at, first_confirmed_at)
        self.assertEqual(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.TRANSFER_CONFIRMED_RECEIVED,
            ).count(),
            1,
        )

    def test_one_sent_transfer_blocks_reopening_but_still_needs_confirmation(self):
        self._finalize()
        transfer = SettlementTransfer.objects.get(payer=self.member_a)
        sent = self.client.post(self._sent_url(transfer), **_auth(self.member_a))
        self.assertEqual(sent.status_code, 200)

        denied = self.client.post(self._reopen_url(), **_auth(self.member_a))
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(denied.data["error_code"], "NOT_CAPTAIN")
        for _ in range(2):
            response = self.client.post(self._reopen_url(), **_auth(self.captain))
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.data["error_code"], "SETTLEMENT_TRANSFER_ACTIVITY")

        transfer.refresh_from_db()
        self.assertIsNotNone(transfer.payer_marked_sent_at)
        self.assertIsNone(transfer.recipient_confirmed_at)
        self.assertFalse(
            ExpenseLedgerEntry.objects.filter(
                event_type=ExpenseLedgerEventType.SETTLEMENT_REOPENED,
            ).exists()
        )
        received = self.client.post(self._received_url(transfer), **_auth(self.member_c))
        self.assertEqual(received.status_code, 200)
        self.assertEqual(self.client.post(self._reopen_url(), **_auth(self.captain)).status_code, 409)

    def test_finalize_pairs_reversed_balances_above_the_optimal_cap(self):
        for index in range(17):
            member = create_completed_user(
                f"settlement-extra-{index}@example.com",
                f"settlementextra{index}",
                f"SX{index:04d}",
                display_name=f"Extra {index}",
            )
            TripMember.objects.create(
                trip=self.trip,
                user=member,
                role=TripRole.MEMBER,
                status=MemberStatus.ACTIVE,
            )
        Expense.objects.all().delete()
        create_expense(
            trip_id=self.trip.id,
            actor=self.captain,
            title="Large Shared Booking",
            total_amount=Decimal("1800000"),
        )
        expense = Expense.objects.get()
        participants = sorted(expense.participants.all(), key=lambda row: str(row.user_id))
        balances = [*range(1, 10), *range(-9, 0), 0, 0]
        for participant, balance in zip(participants, balances, strict=True):
            set_contribution(
                trip_id=self.trip.id,
                expense_id=expense.id,
                target_user_id=participant.user_id,
                actor=self.captain,
                amount=participant.share_amount + balance,
            )

        response = self._finalize()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["status"], "FINALIZED")
        self.assertEqual(len(response.data["transfers"]), 9)
        self.assertCountEqual(
            SettlementTransfer.objects.values_list("payer_id", "recipient_id", "amount"),
            [
                (participants[17 - i].user_id, participants[i].user_id, Decimal(i + 1))
                for i in range(9)
            ],
        )
        event = ExpenseLedgerEntry.objects.get(event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED)
        self.assertEqual(event.payload["transfer_count"], 9)
