"""Retry keys on settlement finalization (#272)."""
from __future__ import annotations

from uuid import uuid4

from rest_framework.test import APITestCase

from expenses.models import ExpenseLedgerEntry, ExpenseLedgerEventType, TripSettlement
from expenses.tests import test_settlement_api as base
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus


class SettlementFinalizeRetryTests(APITestCase):
    # Reuse the funded trip from the settlement API tests without re-running them here.
    setUp = base.SettlementAPITests.setUp
    _finalize_url = base.SettlementAPITests._finalize_url
    _reopen_url = base.SettlementAPITests._reopen_url

    def _post(self, url, body=None, user=None):
        return self.client.post(url, body or {}, format="json", **base._auth(user or self.captain))

    def _finalized_events(self):
        return ExpenseLedgerEntry.objects.filter(event_type=ExpenseLedgerEventType.SETTLEMENT_FINALIZED)

    def test_same_key_returns_the_active_settlement(self):
        body = {"request_id": str(uuid4())}
        first = self._post(self._finalize_url(), body)
        second = self._post(self._finalize_url(), body)

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.data, first.data)
        self.assertEqual(TripSettlement.objects.filter(trip=self.trip).count(), 1)
        self.assertEqual(self._finalized_events().count(), 1)
        self.assertEqual(self._finalized_events().get().payload["request_id"], body["request_id"])

    def test_different_or_missing_key_still_conflicts(self):
        self._post(self._finalize_url(), {"request_id": str(uuid4())})

        other_key = self._post(self._finalize_url(), {"request_id": str(uuid4())})
        no_key = self._post(self._finalize_url())

        self.assertEqual(other_key.status_code, 409)
        self.assertEqual(other_key.data["error_code"], "SETTLEMENT_ALREADY_FINALIZED")
        self.assertEqual(no_key.status_code, 409)

    def test_key_from_a_reopened_settlement_does_not_finalize_again(self):
        body = {"request_id": str(uuid4())}
        self._post(self._finalize_url(), body)
        self.assertEqual(self._post(self._reopen_url()).status_code, 200)

        stale = self._post(self._finalize_url(), body)
        fresh = self._post(self._finalize_url(), {"request_id": str(uuid4())})

        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.data["error_code"], "SETTLEMENT_NOT_FINALIZED")
        self.assertEqual(fresh.status_code, 200)
        self.assertEqual(self._finalized_events().count(), 2)

    def test_key_is_scoped_to_the_actor(self):
        body = {"request_id": str(uuid4())}
        self._post(self._finalize_url(), body)
        TripMember.objects.filter(trip=self.trip, user=self.captain).update(role=TripRole.MEMBER)
        TripMember.objects.filter(trip=self.trip, user=self.member_a, status=MemberStatus.ACTIVE).update(
            role=TripRole.CAPTAIN,
        )

        res = self._post(self._finalize_url(), body, user=self.member_a)

        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "SETTLEMENT_ALREADY_FINALIZED")

    def test_replay_still_returns_the_settlement_after_the_trip_completes(self):
        body = {"request_id": str(uuid4())}
        first = self._post(self._finalize_url(), body)
        Trip.objects.filter(pk=self.trip.pk).update(status=TripStatus.COMPLETED)

        replay = self._post(self._finalize_url(), body)
        no_key = self._post(self._finalize_url())

        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.data, first.data)
        self.assertEqual(no_key.status_code, 409)

    def test_rejects_an_invalid_key(self):
        res = self._post(self._finalize_url(), {"request_id": "nope"})

        self.assertEqual(res.status_code, 400)
        self.assertFalse(TripSettlement.objects.filter(trip=self.trip).exists())
