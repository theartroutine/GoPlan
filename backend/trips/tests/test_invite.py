from __future__ import annotations

from functools import partial
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache as throttle_cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.test import APITestCase

from friends.models import Friendship
from notifications.models import Notification, NotificationType
from test_helpers import auth_headers as _auth, create_completed_user, create_trip_with_captain
from trips.models import InvitationStatus, MemberStatus, Trip, TripInvitation, TripMember, TripRole, TripStatus

User = get_user_model()


def _make_friendship(u1, u2):
    low, high = (u1, u2) if str(u1.pk) < str(u2.pk) else (u2, u1)
    return Friendship.objects.create(user_low=low, user_high=high)


_make_trip = partial(create_trip_with_captain, name="T", destination="D")


def _invite_url(trip_id):
    return f"/api/trips/{trip_id}/invitations"


def _invitable_url(trip_id):
    return f"/api/trips/{trip_id}/invitations/invitable-friends"


class SendInvitationTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.friend1 = create_completed_user("f1@example.com", "friend1", "F1_001")
        self.friend2 = create_completed_user("f2@example.com", "friend2", "F2_001")
        self.stranger = create_completed_user("str@example.com", "stranger", "STR001")
        self.trip = _make_trip(self.captain)
        _make_friendship(self.captain, self.friend1)
        self.friendship2 = _make_friendship(self.captain, self.friend2)

    def test_captain_can_invite_friends_201(self):
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id), str(self.friend2.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip, status=InvitationStatus.PENDING).count(), 2)

    def test_cannot_invite_non_friend_400(self):
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.stranger.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("error_code", res.data)

    def test_cannot_invite_existing_member_400(self):
        TripMember.objects.create(trip=self.trip, user=self.friend1, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)

    def test_duplicate_pending_invite_400(self):
        TripInvitation.objects.create(
            trip=self.trip,
            inviter=self.captain,
            invitee=self.friend1,
            status=InvitationStatus.PENDING,
        )
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)

    def test_mixed_batch_preserves_recipient_error_priority_and_rolls_back(self):
        TripInvitation.objects.create(trip=self.trip, inviter=self.captain, invitee=self.friend2)
        TripMember.objects.create(trip=self.trip, user=self.friend2, role=TripRole.MEMBER)

        def assert_rejected(code):
            with self.captureOnCommitCallbacks() as callbacks:
                res = self.client.post(
                    _invite_url(self.trip.pk),
                    {"invitee_ids": [str(self.friend1.pk), str(self.friend2.pk)]},
                    format="json",
                    **_auth(self.captain),
                )
            self.assertEqual(res.status_code, 400)
            self.assertEqual(res.data["error_code"], code)
            self.assertEqual(self.trip.invitations.count(), 1)
            self.assertFalse(Notification.objects.exists())
            self.assertEqual(callbacks, [])

        assert_rejected("ALREADY_MEMBER")
        self.friendship2.delete()
        assert_rejected("NOT_FRIEND")
        _make_friendship(self.captain, self.friend2)
        self.trip.memberships.filter(user=self.friend2).update(status=MemberStatus.LEFT)
        assert_rejected("ALREADY_INVITED")

    def test_self_invite_takes_priority_over_friendship_and_membership(self):
        res = self.client.post(
            _invite_url(self.trip.pk),
            {"invitee_ids": [str(self.captain.pk)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["detail"], "Cannot invite yourself.")

    def test_non_captain_cannot_invite_403(self):
        TripMember.objects.create(trip=self.trip, user=self.friend1, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend2.id)]},
            format="json",
            **_auth(self.friend1),
        )
        self.assertEqual(res.status_code, 403)

    def test_cannot_invite_to_cancelled_trip_400(self):
        self.trip.status = TripStatus.CANCELLED
        self.trip.save(update_fields=["status"])
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("error_code", res.data)

    def test_cannot_invite_to_completed_trip_400(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("error_code", res.data)

    def test_duplicate_invitee_ids_400(self):
        res = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(self.friend1.id), str(self.friend1.id)]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 400)
        self.assertNotIn("One or more users not found", str(res.data))

    def test_listing_invitations_does_not_consume_send_invitation_quota(self):
        throttle_cache.clear()
        rates = {
            **ScopedRateThrottle.THROTTLE_RATES,
            "trips_send_invitations": "1/hour",
            "trips_invitations_list": "120/hour",
        }

        with patch.object(ScopedRateThrottle, "THROTTLE_RATES", rates):
            post_response = self.client.post(
                _invite_url(self.trip.id),
                {"invitee_ids": [str(self.friend1.id)]},
                format="json",
                **_auth(self.captain),
            )
            self.assertEqual(post_response.status_code, 201)

            get_response = self.client.get(_invite_url(self.trip.id), **_auth(self.captain))
            self.assertEqual(get_response.status_code, 200)


class InvitableFriendsTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.friend1 = create_completed_user("f1@example.com", "friend1", "F1_001")
        self.friend2 = create_completed_user("f2@example.com", "friend2", "F2_001")
        self.trip = _make_trip(self.captain)
        _make_friendship(self.captain, self.friend1)
        _make_friendship(self.captain, self.friend2)

    def test_returns_eligible_friends(self):
        res = self.client.get(_invitable_url(self.trip.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        ids = [u["id"] for u in res.data["users"]]
        self.assertIn(str(self.friend1.id), ids)
        self.assertIn(str(self.friend2.id), ids)

    def test_excludes_existing_members(self):
        TripMember.objects.create(trip=self.trip, user=self.friend1, role=TripRole.MEMBER, status=MemberStatus.ACTIVE)
        res = self.client.get(_invitable_url(self.trip.id), **_auth(self.captain))
        ids = [u["id"] for u in res.data["users"]]
        self.assertNotIn(str(self.friend1.id), ids)

    def test_excludes_pending_invitees(self):
        TripInvitation.objects.create(
            trip=self.trip,
            inviter=self.captain,
            invitee=self.friend2,
            status=InvitationStatus.PENDING,
        )
        res = self.client.get(_invitable_url(self.trip.id), **_auth(self.captain))
        ids = [u["id"] for u in res.data["users"]]
        self.assertNotIn(str(self.friend2.id), ids)


class InactiveInviteeTests(APITestCase):
    """Deactivated friends cannot be listed or newly invited."""

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.active_friend = create_completed_user("f1@example.com", "friend1", "F1_001")
        self.inactive_friend = create_completed_user("f2@example.com", "friend2", "F2_001")
        self.trip = _make_trip(self.captain)
        _make_friendship(self.captain, self.active_friend)
        _make_friendship(self.captain, self.inactive_friend)
        User.objects.filter(pk=self.inactive_friend.pk).update(is_active=False)

    def _send(self, users):
        return self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(u.id) for u in users]},
            format="json",
            **_auth(self.captain),
        )

    def test_invitable_friends_excludes_inactive_friend(self):
        res = self.client.get(_invitable_url(self.trip.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        ids = [u["id"] for u in res.data["users"]]
        self.assertEqual(ids, [str(self.active_friend.id)])

    def test_inviting_inactive_friend_matches_unknown_user_response(self):
        inactive = self._send([self.inactive_friend])
        unknown = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": ["00000000-0000-0000-0000-000000000000"]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(inactive.status_code, 400)
        self.assertEqual(inactive.data, unknown.data)
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())
        self.assertFalse(Notification.objects.filter(recipient=self.inactive_friend).exists())

    def test_closed_trip_does_not_reveal_inactive_friend(self):
        Trip.objects.filter(pk=self.trip.pk).update(status=TripStatus.COMPLETED)
        inactive = self._send([self.inactive_friend])
        unknown = self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": ["00000000-0000-0000-0000-000000000000"]},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(inactive.status_code, 400)
        self.assertEqual(inactive.data, unknown.data)

    def test_batch_with_inactive_friend_creates_nothing(self):
        res = self._send([self.active_friend, self.inactive_friend])
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "INVITE_ERROR")
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())
        self.assertFalse(
            Notification.objects.filter(
                recipient__in=[self.active_friend, self.inactive_friend]
            ).exists()
        )

    def test_deactivation_after_lookup_is_caught_under_the_trip_lock(self):
        User.objects.filter(pk=self.inactive_friend.pk).update(is_active=True)
        from trips.services import invitations

        original = invitations._assert_captain

        def deactivate_then_check(trip, captain):
            User.objects.filter(pk=self.inactive_friend.pk).update(is_active=False)
            return original(trip, captain)

        with patch.object(invitations, "_assert_captain", side_effect=deactivate_then_check):
            res = self._send([self.active_friend, self.inactive_friend])

        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "INVITE_ERROR")
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())

    def test_active_friend_control_still_invited(self):
        res = self._send([self.active_friend])
        self.assertEqual(res.status_code, 201)
        self.assertTrue(
            TripInvitation.objects.filter(
                trip=self.trip, invitee=self.active_friend, status=InvitationStatus.PENDING
            ).exists()
        )
        self.assertTrue(
            Notification.objects.filter(
                recipient=self.active_friend, type=NotificationType.TRIP_INVITATION
            ).exists()
        )


class InvitationBatchTests(APITestCase):
    """A batch holds 1 to 20 invitees and is created entirely or not at all (#322)."""

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.trip = _make_trip(self.captain)
        self.friends = [
            create_completed_user(f"b{n}@example.com", f"batch{n}", f"B{n:05d}")
            for n in range(21)
        ]
        for friend in self.friends:
            _make_friendship(self.captain, friend)

    def _send(self, users):
        return self.client.post(
            _invite_url(self.trip.id),
            {"invitee_ids": [str(u.id) for u in users]},
            format="json",
            **_auth(self.captain),
        )

    def test_twenty_invitees_are_accepted(self):
        with CaptureQueriesContext(connection) as queries:
            res = self._send(self.friends[:20])
        self.assertEqual(res.status_code, 201)
        self.assertEqual(len(res.data["invitations"]), 20)
        self.assertEqual(TripInvitation.objects.filter(trip=self.trip).count(), 20)
        # No request key here, so there is no separate replay lookup.
        for model in (Friendship, TripInvitation):
            table = connection.ops.quote_name(model._meta.db_table)
            reads = [
                query["sql"] for query in queries
                if query["sql"].startswith("SELECT") and f"FROM {table}" in query["sql"]
            ]
            self.assertEqual(len(reads), 1, model.__name__)

    def test_twenty_one_invitees_are_rejected_without_invitations(self):
        res = self._send(self.friends)
        self.assertEqual(res.status_code, 400)
        self.assertIn("invitee_ids", res.data)
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())
        self.assertFalse(Notification.objects.filter(recipient__in=self.friends).exists())

    def test_empty_batch_is_rejected(self):
        res = self._send([])
        self.assertEqual(res.status_code, 400)
        self.assertIn("invitee_ids", res.data)

    def test_one_stale_recipient_rolls_back_the_whole_batch(self):
        from trips.services import invitations

        batch = self.friends[:3]
        original = invitations.create_notification

        def others_join_after_first_invite(*args, **kwargs):
            # The first invitation is written whatever order the batch is processed in.
            result = original(*args, **kwargs)
            for friend in batch:
                if friend.pk != kwargs["recipient"].pk:
                    TripMember.objects.create(
                        trip=self.trip, user=friend, role=TripRole.MEMBER, status=MemberStatus.ACTIVE,
                    )
            return result

        with patch.object(invitations, "create_notification", side_effect=others_join_after_first_invite) as notify:
            res = self._send(batch)

        notify.assert_called_once()
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error_code"], "ALREADY_MEMBER")
        self.assertFalse(TripInvitation.objects.filter(trip=self.trip).exists())
        self.assertFalse(Notification.objects.filter(recipient__in=self.friends).exists())
        self.assertFalse(TripMember.objects.filter(trip=self.trip, user__in=batch).exists())
