from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date
import time
from threading import Barrier, Event
from unittest.mock import patch

from django.core.cache import cache
from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from friends.models import Friendship
from notifications.models import Notification
from test_helpers import create_completed_user
from trips.models import (
    InvitationStatus,
    MemberStatus,
    Trip,
    TripInvitation,
    TripMember,
    TripRole,
    TripStatus,
)
from trips.services import (
    InvitationCancelledError,
    InvitationError,
    accept_invitation,
    cancel_trip_invitation,
    create_trip,
    send_trip_invitations,
)


def _befriend(user_a, user_b):
    low, high = sorted((user_a, user_b), key=lambda user: str(user.pk))
    Friendship.objects.create(user_low=low, user_high=high)


def _cancel_url(trip_id, invitation_id):
    return f"/api/trips/{trip_id}/invitations/{invitation_id}/cancel"


class CancelInvitationTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.captain = create_completed_user("cap@example.test", "captain", "CAP001")
        self.member = create_completed_user("mem@example.test", "member", "MEM001")
        self.invitee = create_completed_user("inv@example.test", "invitee", "INV001")
        self.trip = create_trip(
            captain=self.captain, name="Lake", destination="Private",
            start_date=date(2026, 6, 1), end_date=date(2026, 6, 5),
        )
        TripMember.objects.create(trip=self.trip, user=self.member, role=TripRole.MEMBER)
        _befriend(self.captain, self.invitee)
        [self.invitation] = send_trip_invitations(self.trip, self.captain, [self.invitee.pk])
        self.url = _cancel_url(self.trip.pk, self.invitation.pk)

    def cancel(self, user, url=None):
        self.client.force_authenticate(user)
        return self.client.post(url or self.url)

    def assert_pending(self):
        self.invitation.refresh_from_db()
        self.assertEqual(self.invitation.status, InvitationStatus.PENDING)

    def test_captain_cancels_and_the_invitee_can_no_longer_respond(self):
        notifications = Notification.objects.count()
        res = self.cancel(self.captain)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["invitation"]["id"], str(self.invitation.pk))
        self.assertEqual(res.data["invitation"]["status"], InvitationStatus.CANCELLED)
        self.assertEqual(res.data["invitation"]["invitee"]["id"], str(self.invitee.pk))
        self.invitation.refresh_from_db()
        self.assertEqual(self.invitation.status, InvitationStatus.CANCELLED)
        self.assertIsNone(self.invitation.responded_at)
        self.assertEqual(Notification.objects.count(), notifications)

        self.client.force_authenticate(self.invitee)
        for action in ("accept", "decline"):
            res = self.client.post(f"/api/invitations/{self.invitation.pk}/{action}")
            self.assertEqual(res.status_code, 409)
            self.assertEqual(res.data["error_code"], "INVITATION_CANCELLED")
        self.assertFalse(self.trip.memberships.filter(user=self.invitee).exists())

        # The invitation notification resolves to its current status at read time.
        res = self.client.get("/api/notifications/")
        [item] = res.data["results"]
        self.assertEqual(item["payload"]["invitation_status"], InvitationStatus.CANCELLED)

        self.client.force_authenticate(self.captain)
        res = self.client.get(f"/api/trips/{self.trip.pk}/invitations")
        self.assertEqual(res.data["invitations"], [])

    def test_captain_can_invite_the_same_friend_again(self):
        self.assertEqual(self.cancel(self.captain).status_code, 200)
        res = self.client.get(f"/api/trips/{self.trip.pk}/invitations/invitable-friends")
        self.assertIn(str(self.invitee.pk), [user["id"] for user in res.data["users"]])
        res = self.client.post(
            f"/api/trips/{self.trip.pk}/invitations",
            {"invitee_ids": [str(self.invitee.pk)]}, format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(
            TripInvitation.objects.filter(trip=self.trip, invitee=self.invitee).count(), 2,
        )

    def test_non_captain_member_gets_403(self):
        res = self.cancel(self.member)
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.data["error_code"], "NOT_CAPTAIN")
        self.assert_pending()

    def test_trip_creator_who_handed_over_captaincy_gets_403(self):
        TripMember.objects.filter(trip=self.trip, user=self.captain).update(role=TripRole.MEMBER)
        TripMember.objects.filter(trip=self.trip, user=self.member).update(role=TripRole.CAPTAIN)
        self.assertEqual(Trip.objects.get(pk=self.trip.pk).created_by, self.captain)
        self.assertEqual(self.cancel(self.captain).status_code, 403)
        self.assert_pending()
        # The current captain can cancel an invitation the former captain sent.
        self.assertEqual(self.cancel(self.member).status_code, 200)

    def test_non_members_and_invitees_get_404(self):
        outsider = create_completed_user("out@example.test", "outsider", "OUT001")
        for user in (outsider, self.invitee):
            res = self.cancel(user)
            self.assertEqual(res.status_code, 404)
            self.assertEqual(res.data["error_code"], "TRIP_NOT_FOUND")
        TripMember.objects.filter(trip=self.trip, user=self.member).update(status=MemberStatus.LEFT)
        self.assertEqual(self.cancel(self.member).status_code, 404)
        self.assert_pending()

    def test_invitation_from_another_trip_gets_404(self):
        other_trip = create_trip(
            captain=self.captain, name="Sea", destination="Coast",
            start_date=date(2026, 7, 1), end_date=date(2026, 7, 2),
        )
        res = self.cancel(self.captain, _cancel_url(other_trip.pk, self.invitation.pk))
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.data["error_code"], "INVITATION_NOT_FOUND")
        self.assert_pending()

    def test_only_pending_invitations_can_be_cancelled(self):
        self.assertEqual(self.cancel(self.captain).status_code, 200)
        res = self.cancel(self.captain)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "INVITATION_ERROR")

        for status in (InvitationStatus.ACCEPTED, InvitationStatus.DECLINED):
            TripInvitation.objects.filter(pk=self.invitation.pk).update(status=status)
            self.assertEqual(self.cancel(self.captain).status_code, 409)
            self.invitation.refresh_from_db()
            self.assertEqual(self.invitation.status, status)

    def test_terminal_trips_reject_cancellation(self):
        Trip.objects.filter(pk=self.trip.pk).update(status=TripStatus.COMPLETED)
        res = self.cancel(self.captain)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")
        self.assert_pending()

    def test_cancellation_is_throttled(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "trips_cancel_invitation": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            self.assertEqual(self.cancel(self.captain).status_code, 200)
            self.assertEqual(self.cancel(self.captain).status_code, 429)


class CancelInvitationRaces(TransactionTestCase):
    def setUp(self):
        self.captain = create_completed_user("owner@example.test", "owner", "OWN001")
        self.guest = create_completed_user("guest@example.test", "guest", "GST001")
        self.trip = create_trip(
            captain=self.captain, name="Lake", destination="Private",
            start_date=date(2026, 6, 1), end_date=date(2026, 6, 5),
        )
        self.invitation = TripInvitation.objects.create(
            trip=self.trip, inviter=self.captain, invitee=self.guest,
        )

    def accept(self):
        return accept_invitation(self.invitation.pk, self.guest)

    def cancel(self):
        return cancel_trip_invitation(self.trip.pk, self.invitation.pk, self.captain)

    @staticmethod
    def attempt(operation, barrier=None):
        try:
            if barrier:
                barrier.wait()
            return operation()
        except InvitationError as error:
            return error
        finally:
            connections.close_all()

    def race(self, *operations):
        barrier = Barrier(len(operations), timeout=5)
        with ThreadPoolExecutor(max_workers=len(operations)) as pool:
            return list(pool.map(lambda operation: self.attempt(operation, barrier), operations))

    def test_cancel_serializes_with_accept(self):
        joined, cancelled = self.race(self.accept, self.cancel)
        self.invitation.refresh_from_db()
        is_member = self.trip.memberships.filter(user=self.guest, status=MemberStatus.ACTIVE).exists()
        if isinstance(joined, InvitationError):
            # Cancel won the trip lock first.
            self.assertIsInstance(joined, InvitationCancelledError)
            self.assertIsInstance(cancelled, TripInvitation)
            self.assertEqual(self.invitation.status, InvitationStatus.CANCELLED)
            self.assertFalse(is_member)
        else:
            self.assertIsInstance(joined, TripMember)
            self.assertIsInstance(cancelled, InvitationError)
            self.assertEqual(self.invitation.status, InvitationStatus.ACCEPTED)
            self.assertTrue(is_member)
        with self.assertRaises(InvitationError):
            accept_invitation(self.invitation.pk, self.guest)

    def test_cancel_waits_for_an_accept_that_holds_the_trip_lock(self):
        locked = Event()

        def hold_lock(*_args):
            # Runs inside the accept transaction, after the trip row is locked.
            locked.set()
            time.sleep(0.3)

        with patch("trips.services.invitations.invalidate_trip_tab", side_effect=hold_lock):
            with ThreadPoolExecutor(max_workers=2) as pool:
                joined = pool.submit(self.attempt, self.accept)
                self.assertTrue(locked.wait(5))
                cancelled = pool.submit(self.attempt, self.cancel)
                joined, cancelled = joined.result(), cancelled.result()

        self.assertIsInstance(joined, TripMember)
        self.assertIsInstance(cancelled, InvitationError)
        self.assertNotIsInstance(cancelled, InvitationCancelledError)
        self.invitation.refresh_from_db()
        self.assertEqual(self.invitation.status, InvitationStatus.ACCEPTED)
