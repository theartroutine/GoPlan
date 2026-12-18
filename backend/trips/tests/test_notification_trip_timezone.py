from datetime import date

from django.test import TestCase

from friends.models import Friendship
from notifications.models import Notification, NotificationType
from test_helpers import create_completed_user
from trips.models import TripInvitation, TripRole
from trips.services import (
    accept_invitation, cancel_trip, create_trip, decline_invitation, manage_invite_link,
    remove_member, send_trip_invitations, use_invite_link,
)


class TripNotificationTimezoneTests(TestCase):
    """Trip notifications carry the trip zone so clients show trip-local absolute times (#337)."""

    def setUp(self):
        self.captain = create_completed_user("tz-captain@example.test", "tzcaptain", "TZC001")
        self.trip = create_trip(
            captain=self.captain, name="Kyoto", destination="Kyoto",
            start_date=date.today(), end_date=date.today(), timezone="Asia/Tokyo",
        )

    def user(self, key):
        return create_completed_user(f"tz-{key}@example.test", f"tz{key}", f"TZ{key.upper()[:3]}1")

    def assert_trip_timezone(self, notification_type):
        payloads = list(Notification.objects.filter(type=notification_type).values_list("payload", flat=True))
        self.assertTrue(payloads, notification_type)
        for payload in payloads:
            self.assertEqual(payload["trip_timezone"], "Asia/Tokyo")

    def test_every_trip_notification_type_snapshots_the_trip_zone(self):
        friend = self.user("fri")
        low, high = sorted([self.captain, friend], key=lambda user: str(user.pk))
        Friendship.objects.create(user_low=low, user_high=high)
        send_trip_invitations(self.trip, self.captain, [friend.pk])
        self.assert_trip_timezone(NotificationType.TRIP_INVITATION)

        accept_invitation(TripInvitation.objects.get(invitee=friend).pk, friend)
        self.assert_trip_timezone(NotificationType.TRIP_INVITATION_ACCEPTED)

        decliner = self.user("dec")
        invitation = TripInvitation.objects.create(trip=self.trip, inviter=self.captain, invitee=decliner)
        decline_invitation(invitation.pk, decliner)
        self.assert_trip_timezone(NotificationType.TRIP_INVITATION_DECLINED)

        guest = self.user("gue")
        link = manage_invite_link(self.trip.pk, self.captain, action="replace")
        Notification.objects.filter(type=NotificationType.TRIP_INVITATION_ACCEPTED).delete()
        use_invite_link(guest, credential=link["credential"], action="accept", user_id=guest.pk)
        self.assert_trip_timezone(NotificationType.TRIP_INVITATION_ACCEPTED)

        remove_member(self.trip.pk, guest.pk, self.captain)
        self.assert_trip_timezone(NotificationType.TRIP_MEMBER_REMOVED)

        self.assertEqual(self.trip.memberships.get(user=friend).role, TripRole.MEMBER)
        cancel_trip(self.trip.pk, self.captain)
        self.assert_trip_timezone(NotificationType.TRIP_CANCELLED)
