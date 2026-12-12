from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from threading import Barrier
from unittest.mock import patch

from django.db import connections
from django.test import TransactionTestCase
from rest_framework.test import APITestCase
from rest_framework.throttling import ScopedRateThrottle

from expenses.services import create_expense
from friends.models import Friendship
from notifications.models import Notification, NotificationType
from test_helpers import create_completed_user
from trips.models import TripInvitation, TripInviteLink, TripStatus
from trips.services import (
    InvitationError, LinkUnavailable, accept_invitation, create_trip, leave_trip,
    manage_invite_link, remove_member, use_invite_link,
)

JOIN = "/api/invitations/link"


class InviteLinkTests(APITestCase):
    def setUp(self):
        self.captain = create_completed_user("captain@example.test", "captain", "CAP001")
        self.guest = create_completed_user("guest@example.test", "guest", "GST001")
        self.trip = create_trip(
            captain=self.captain, name="Lake", destination="Private",
            start_date=date.today(), end_date=date.today(),
        )
        self.manage = f"/api/trips/{self.trip.pk}/invite-link"
        self.client.force_authenticate(self.captain)

    def issue(self, version=None):
        result = self.client.post(self.manage, {"action": "replace", "version": version}, format="json")
        self.assertEqual(result.status_code, 200)
        return result.data

    def visit(self, link, action="preview"):
        return self.client.post(JOIN, {
            "credential": link["credential"], "action": action, "user_id": str(self.guest.pk),
        }, format="json")

    def test_non_friend_must_confirm_once_and_expense_snapshot_stays_intact(self):
        expense = create_expense(trip_id=self.trip.pk, actor=self.captain, title="Taxi", total_amount=Decimal("200"))
        link = self.issue()
        self.client.force_authenticate(self.guest)
        preview = self.visit(link)
        self.assertEqual(set(preview.data), {"name", "expires_at", "member_trip_id"})
        self.assertIsNone(preview.data["member_trip_id"])
        self.assertEqual(self.trip.memberships.count(), 1)
        for _ in range(2):
            self.assertEqual(self.visit(link, "accept").data["trip_id"], str(self.trip.pk))
        self.assertEqual(self.trip.memberships.get(user=self.guest).role, "MEMBER")
        self.assertEqual(expense.participants.count(), 1)
        self.assertFalse(Friendship.objects.exists())
        self.assertEqual(Notification.objects.filter(
            recipient=self.captain, type=NotificationType.TRIP_INVITATION_ACCEPTED,
        ).count(), 1)

    def test_access_validation_and_captain_idempotence(self):
        self.assertEqual(self.client.get(self.manage).data["status"], "none")
        link = self.issue()
        response = self.client.get(self.manage)
        self.assertEqual(response.data["credential"], link["credential"])
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(self.client.get(JOIN).status_code, 405)
        self.assertEqual(self.visit(link, "accept").status_code, 404)  # Mismatched user.
        captain_result = self.client.post(JOIN, {
            "credential": link["credential"], "user_id": self.captain.pk, "action": "accept",
        }, format="json")
        self.assertEqual(captain_result.status_code, 200)
        self.assertEqual(self.trip.memberships.get().role, "CAPTAIN")
        self.client.force_authenticate(None)
        self.assertEqual(self.visit(link).status_code, 401)
        self.client.force_authenticate(self.guest)
        self.guest.is_profile_completed = False
        self.assertEqual(self.visit(link, "accept").status_code, 403)
        self.guest.is_profile_completed = True
        self.assertEqual(self.client.get(self.manage).status_code, 404)
        self.assertEqual(self.visit({"credential": "bad"}).status_code, 400)
        self.assertEqual(self.visit(link, "other").status_code, 400)
        self.assertEqual(self.visit({"credential": "0" * 32 + ":" + "x" * 43}).status_code, 404)
        self.assertEqual(self.visit(link, "accept").status_code, 200)
        self.assertEqual(self.visit(link).data["member_trip_id"], str(self.trip.pk))
        self.assertEqual(self.client.get(self.manage).status_code, 403)
        for action in ("revoke", "replace"):
            result = self.client.post(self.manage, {"action": action, "version": link["version"]}, format="json")
            self.assertEqual(result.status_code, 403)

    def test_scoped_limits(self):
        rates = {**ScopedRateThrottle.THROTTLE_RATES, "trips_manage_link": "1/hour", "trips_use_link": "1/hour"}
        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            link = self.issue()
            self.assertEqual(self.client.get(self.manage).status_code, 429)
            self.client.force_authenticate(self.guest)
            self.assertEqual(self.visit(link).status_code, 200)
            self.assertEqual(self.visit(link, "accept").status_code, 429)

    def test_preview_cannot_outlive_replacement_revocation_expiry_or_terminal_state(self):
        old = self.issue()
        link = self.issue(old["version"])
        stale = self.client.post(self.manage, {"action": "revoke", "version": old["version"]}, format="json")
        self.assertEqual(stale.status_code, 409)
        self.client.force_authenticate(self.guest)
        self.assertEqual(self.visit(old, "accept").status_code, 404)
        self.assertEqual(self.visit(link).status_code, 200)
        self.client.force_authenticate(self.captain)
        revoked = self.client.post(self.manage, {"action": "revoke", "version": link["version"]}, format="json")
        self.assertNotIn("credential", revoked.data)
        self.client.force_authenticate(self.guest)
        self.assertEqual(self.visit(link, "accept").status_code, 404)
        self.client.force_authenticate(self.captain)
        link = self.issue(revoked.data["version"])
        record = TripInviteLink.objects.get(trip=self.trip)
        self.assertEqual(record.expires_at - record.issued_at, timedelta(days=7))
        with patch("trips.services.invite_links.timezone.now", return_value=record.expires_at):
            self.assertEqual(self.client.get(self.manage).data["status"], "expired")
            self.client.force_authenticate(self.guest)
            self.assertEqual(self.visit(link, "accept").status_code, 404)
        for state in (TripStatus.COMPLETED, TripStatus.CANCELLED):
            self.trip.status = state
            self.trip.save()
            self.client.force_authenticate(self.captain)
            self.assertEqual(self.client.get(self.manage).status_code, 409)
            self.client.force_authenticate(self.guest)
            for action in ("preview", "accept"):
                result = self.visit(link, action)
                self.assertEqual(result.status_code, 404)
                self.assertNotIn(self.trip.name, str(result.data))
        self.assertEqual(self.trip.memberships.count(), 1)

    def test_departure_requires_fresh_link_and_direct_invitation_is_resolved(self):
        direct = TripInvitation.objects.create(trip=self.trip, inviter=self.captain, invitee=self.guest)
        link = self.issue()
        self.client.force_authenticate(self.guest)
        self.assertEqual(self.visit(link, "accept").status_code, 200)
        direct.refresh_from_db()
        self.assertEqual(direct.status, "ACCEPTED")
        self.assertIsNotNone(direct.responded_at)
        remove_member(self.trip.pk, self.guest.pk, self.captain)
        self.assertEqual(self.visit(link).status_code, 404)
        self.assertEqual(self.visit(link, "accept").status_code, 404)
        with self.assertRaises(InvitationError):
            accept_invitation(direct.pk, self.guest)
        self.client.force_authenticate(self.captain)
        fresh = self.issue(link["version"])
        self.client.force_authenticate(self.guest)
        self.assertEqual(self.visit(fresh, "accept").status_code, 200)
        leave_trip(self.trip.pk, self.guest)
        self.assertEqual(self.visit(fresh, "accept").status_code, 404)
        self.assertEqual(self.trip.memberships.filter(user=self.guest).count(), 2)


class LinkRaces(TransactionTestCase):
    def setUp(self):
        self.captain = create_completed_user("owner@example.test", "owner", "OWN001")
        self.guest = create_completed_user("visitor@example.test", "visitor", "VIS001")
        self.trip = create_trip(
            captain=self.captain, name="Lake", destination="Private",
            start_date=date.today(), end_date=date.today(),
        )
        self.link = manage_invite_link(self.trip.pk, self.captain, action="replace")

    def join(self):
        return use_invite_link(self.guest, action="accept", credential=self.link["credential"], user_id=self.guest.pk)

    def race(self, other):
        barrier = Barrier(2, timeout=5)

        def run(operation):
            try:
                barrier.wait()
                return operation()
            except InvitationError as error:
                return error
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(run, [self.join, other]))

    def test_two_confirmations(self):
        results = self.race(self.join)
        self.assertEqual(results, [{"trip_id": str(self.trip.pk)}] * 2)
        self.assertEqual(Notification.objects.count(), 1)

    def test_direct_acceptance(self):
        direct = TripInvitation.objects.create(trip=self.trip, inviter=self.captain, invitee=self.guest)
        results = self.race(lambda: accept_invitation(direct.pk, self.guest))
        self.assertIsInstance(results[0], dict)
        self.assertEqual(self.trip.memberships.filter(user=self.guest).count(), 1)
        self.assertEqual(Notification.objects.count(), 1)
        direct.refresh_from_db()
        self.assertEqual(direct.status, "ACCEPTED")

    def test_revoke_serializes_with_accept(self):
        version = TripInviteLink.objects.get(trip=self.trip).version
        joined, revoked = self.race(lambda: manage_invite_link(
            self.trip.pk, self.captain, action="revoke", version=version,
        ))
        self.assertEqual(revoked["status"], "revoked")
        self.assertEqual(self.trip.memberships.filter(user=self.guest).exists(), isinstance(joined, dict))
        with self.assertRaises(LinkUnavailable):
            self.join()
