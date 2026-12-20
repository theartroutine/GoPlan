from __future__ import annotations

from functools import partial
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from test_helpers import create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import leave_trip, remove_member


_make_trip = partial(create_trip_with_captain, name="Hook Trip")


def _add_member(trip, user):
    return TripMember.objects.create(
        trip=trip,
        user=user,
        role=TripRole.MEMBER,
        status=MemberStatus.ACTIVE,
    )


class TripChatMembershipHookTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("hook-cap@example.com", "hookcap", "HCA001")
        self.member = create_completed_user("hook-mem@example.com", "hookmem", "HME001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)

    def test_remove_member_notifies_chat_kick(self):
        with patch("chat.services.notify_trip_chat_member_removed") as mock_notify:
            remove_member(self.trip.id, self.member.id, self.captain)

        mock_notify.assert_called_once_with(
            trip_id=self.trip.id,
            user_id=self.member.id,
        )

    def test_leave_trip_notifies_chat_kick(self):
        with patch("chat.services.notify_trip_chat_member_removed") as mock_notify:
            leave_trip(self.trip.id, self.member)

        mock_notify.assert_called_once_with(
            trip_id=self.trip.id,
            user_id=self.member.id,
        )

    def test_leave_trip_locks_trip_before_membership(self):
        with patch("chat.services.notify_trip_chat_member_removed"):
            with CaptureQueriesContext(connection) as queries:
                leave_trip(self.trip.id, self.member)

        lock_queries = [
            query["sql"]
            for query in queries.captured_queries
            if "FOR UPDATE" in query["sql"]
        ]

        self.assertGreaterEqual(len(lock_queries), 2)
        self.assertIn('"trips_trip"', lock_queries[0])
        self.assertNotIn('"trips_tripmember"', lock_queries[0])
        self.assertIn('"trips_tripmember"', lock_queries[1])
