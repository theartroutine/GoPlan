import json
import secrets
from datetime import timedelta
from unittest.mock import patch

import http_ece
import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from django.db import transaction
from django.test import override_settings
from django.utils import timezone
from py_vapid import Vapid
from py_vapid.utils import b64urlencode
from rest_framework.test import APITestCase

from notifications.models import Notification, NotificationType, PushDelivery, PushDevice
from notifications.push import stage_push
from notifications.services import create_notification
from notifications.tasks import deliver_push, dispatch_push
from notifications.tests.test_services import _make_trip, _trip_invitation_payload
from test_helpers import create_completed_user
from trips.models import (
    MemberStatus, TimelineActivity, TimelineActivityReminder, TimelineSection,
    TripInvitation, TripMember, TripRole, TripStatus,
)
from trips.services.reminder_dispatch import dispatch_due_timeline_reminders

URL = "/api/notifications/push"


def endpoint():
    return "https://fcm.googleapis.com/fcm/send/" + secrets.token_urlsafe(64)


class PushTests(APITestCase):
    def setUp(self):
        self.user = create_completed_user("one@example.test", "one", "PUS001")
        self.other = create_completed_user("two@example.test", "two", "PUS002")
        self.trip = _make_trip(self.other)
        self.invitation = TripInvitation.objects.create(
            inviter=self.other, invitee=self.user, trip=self.trip,
        )
        self.receiver = ec.generate_private_key(ec.SECP256R1())
        self.auth = secrets.token_bytes(16)
        self.body = {
            "account_id": str(self.user.pk),
            "endpoint": endpoint(),
            "keys": {
                "auth": b64urlencode(self.auth),
                "p256dh": b64urlencode(self.receiver.public_key().public_bytes(
                    serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
                )),
            },
        }
        config = override_settings(
            WEB_PUSH_PRIVATE_KEY=secrets.token_urlsafe(32),
            WEB_PUSH_SUBJECT="mailto:push@example.test",
        )
        config.enable()
        self.addCleanup(config.disable)
        self.client.force_authenticate(self.user)
        # Deny all network I/O. Only capture the final HTTP transport boundary.
        transport = patch("notifications.push.httpx.stream")
        self.transport = transport.start()
        self.addCleanup(transport.stop)
        self.response = self.transport.return_value.__enter__.return_value
        self.response.status_code = 201

    def register(self, **values):
        response = self.client.post(URL, {**self.body, **values}, format="json")
        self.assertEqual(response.status_code, 200)
        return response.json()["device_id"]

    def invite(self):
        with self.captureOnCommitCallbacks(execute=True), patch("notifications.services.async_to_sync"):
            return create_notification(
                self.user, NotificationType.TRIP_INVITATION,
                _trip_invitation_payload(self.trip, self.invitation.pk), self.other,
            )

    def test_auth_and_disabled(self):
        self.client.force_authenticate(None)
        for method in (self.client.get, self.client.post, self.client.delete):
            self.assertEqual(method(URL).status_code, 401)
        self.client.force_authenticate(self.user)
        self.assertEqual(len(self.client.get(URL).json()["public_key"]), 87)
        self.register()
        with override_settings(WEB_PUSH_PRIVATE_KEY=""):
            self.assertEqual(self.client.get(URL).json(), {"public_key": None})
            self.assertEqual(self.client.post(URL, self.body, format="json").status_code, 503)
            self.invite()
        self.assertFalse(PushDelivery.objects.exists())
        self.assertEqual(Notification.objects.count(), 1)

    def test_reject_invalid_keys_and_non_provider_destinations(self):
        invalid = [
            "https://127.0.0.1/private", "https://fcm.googleapis.com.attacker.test/fcm/send/",
            "https://fcm.googleapis.com@localhost/", "https://web.push.apple.com/../",
            "https://web.push.apple.com:443/", "https://web.push.apple.com/%2f",
            "http://web.push.apple.com/", "https://web.push.apple.com/?",
        ]
        for prefix in invalid:
            body = {**self.body, "endpoint": prefix + secrets.token_urlsafe(32)}
            response = self.client.post(URL, body, format="json")
            self.assertEqual(response.status_code, 400)
            self.assertFalse(body["endpoint"] in response.content.decode())
        for key in ("auth", "p256dh"):
            body = {**self.body, "keys": {**self.body["keys"], key: "bad"}}
            self.assertEqual(self.client.post(URL, body, format="json").status_code, 400)
        self.assertFalse(PushDevice.objects.exists())

    def test_idempotent_renewal_ownership_and_unsubscribe(self):
        pk = self.register()
        self.assertTrue(self.register() == pk)
        self.assertTrue(self.register(device_id=pk, endpoint=endpoint()) == pk)
        self.assertEqual(PushDevice.objects.count(), 1)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.post(URL, self.body, format="json").status_code, 409)
        self.assertEqual(self.client.delete(URL, {"device_id": pk}, format="json").status_code, 204)
        self.assertTrue(PushDevice.objects.exists())
        self.client.force_authenticate(self.user)
        for _ in range(2):
            self.assertEqual(self.client.delete(URL, {"device_id": pk}, format="json").status_code, 204)
        self.assertFalse(PushDevice.objects.exists())
        self.assertEqual(self.client.post(URL, {**self.body, "device_id": pk}, format="json").status_code, 409)

    def test_duplicate_endpoint_cannot_cross_accounts(self):
        self.register()
        self.client.force_authenticate(self.other)
        body = {**self.body, "account_id": str(self.other.pk)}
        self.assertEqual(self.client.post(URL, body, format="json").status_code, 409)
        self.assertEqual(PushDevice.objects.get().user_id, self.user.pk)

    def test_rollback_does_not_schedule_and_realtime_still_fires_once(self):
        self.register()
        with self.captureOnCommitCallbacks(execute=True):
            with transaction.atomic():
                create_notification(self.user, NotificationType.TRIP_INVITATION,
                                    _trip_invitation_payload(self.trip, self.invitation.pk))
                transaction.set_rollback(True)
        self.assertFalse(Notification.objects.exists())
        self.assertFalse(PushDelivery.objects.exists())
        with patch("notifications.services.async_to_sync") as ws:
            with self.captureOnCommitCallbacks(execute=True):
                create_notification(self.user, NotificationType.TRIP_INVITATION,
                                    _trip_invitation_payload(self.trip, self.invitation.pk))
                self.assertFalse(PushDelivery.objects.exists())
            ws.return_value.assert_called_once()
        self.assertEqual(PushDelivery.objects.count(), 1)

    def test_encrypted_invitation_for_each_device_once(self):
        self.register()
        self.register(endpoint=endpoint())
        note = self.invite()
        stage_push(note)
        with patch.object(deliver_push, "apply_async") as queue:
            dispatch_push()
        self.assertEqual(queue.call_count, 2)
        for delivery in list(PushDelivery.objects.all()):
            deliver_push(delivery.pk)
            deliver_push(delivery.pk)
            request = self.transport.call_args.kwargs
            self.assertFalse(request["follow_redirects"] or request["trust_env"])
            self.assertTrue(request["verify"])
            self.assertTrue(Vapid.verify(request["headers"]["Authorization"]))
            plaintext = http_ece.decrypt(
                request["content"], private_key=self.receiver, auth_secret=self.auth,
                version="aes128gcm",
            )
            self.assertTrue(json.loads(plaintext) == {
                "device": str(delivery.device_id), "event": str(delivery.notification_id),
            })
        self.assertEqual(self.transport.call_count, 2)
        self.assertEqual(Notification.objects.filter(read_at=None).count(), 1)

    def test_reminder_rechecks_membership(self):
        self.register()
        membership = TripMember.objects.create(trip=self.trip, user=self.user, role=TripRole.MEMBER)
        section = TimelineSection.objects.create(trip=self.trip, section_date=self.trip.start_date)
        activity = TimelineActivity.objects.create(trip=self.trip, section=section, title="Walk")
        for offset in (10, 20):
            TimelineActivityReminder.objects.create(
                activity=activity, offset_minutes_before=offset, due_at_utc=timezone.now(),
            )
        with self.captureOnCommitCallbacks(execute=True), patch("notifications.services.async_to_sync"):
            self.assertEqual(dispatch_due_timeline_reminders(), 2)
        first, second = PushDelivery.objects.all()
        click = {"device_id": first.device_id, "notification_id": first.notification_id}
        deliver_push(first.pk)
        self.assertTrue(self.client.post(URL + "/open", click, format="json").json()["allowed"])
        membership.status = MemberStatus.LEFT
        membership.save()
        deliver_push(second.pk)
        self.assertFalse(self.client.post(URL + "/open", click, format="json").json()["allowed"])
        self.assertEqual(self.transport.call_count, 1)

    def test_terminal_read_revoked_and_inactive(self):
        self.register()
        for obj, attr, value in [
            (self.trip, "status", TripStatus.COMPLETED),
            (self.user, "is_active", False),
            (self.user, "auth_version", 2),
        ]:
            self.invite()
            original = getattr(obj, attr)
            setattr(obj, attr, value)
            obj.save()
            deliver_push(PushDelivery.objects.get().pk)
            setattr(obj, attr, original)
            obj.save()
        self.invite()
        Notification.objects.update(read_at=timezone.now())
        deliver_push(PushDelivery.objects.get().pk)
        self.invite()
        self.invitation.delete()
        deliver_push(PushDelivery.objects.get().pk)
        self.transport.assert_not_called()

    def test_bounded_transient_retries_and_recovery(self):
        self.register()
        self.invite()
        pk = PushDelivery.objects.get().pk
        with patch.object(deliver_push, "apply_async", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                dispatch_push()
        self.transport.side_effect = httpx.ConnectError("offline")
        for attempt in range(3):
            deliver_push(pk)
            deliver_push(pk)
            self.assertEqual(self.transport.call_count, attempt + 1)
            PushDelivery.objects.update(due_at=timezone.now())
            self.transport.side_effect = None
            self.response.status_code = 503
        self.assertFalse(PushDelivery.objects.exists())
        self.assertTrue(PushDevice.objects.exists())

    def test_permanent_errors_expiry_and_revocation(self):
        for status in (302, 403, 404, 410):
            self.register()
            self.invite()
            self.response.status_code = status
            deliver_push(PushDelivery.objects.get().pk)
            self.assertFalse(PushDelivery.objects.exists())
            self.assertEqual(PushDevice.objects.exists(), status not in (404, 410))
        self.register()
        self.invite()
        PushDevice.objects.update(expires_at=timezone.now())
        dispatch_push()
        self.assertFalse(PushDevice.objects.exists())
        self.assertFalse(PushDelivery.objects.exists())

    def test_click_requires_current_session_recipient_and_pending_invitation(self):
        click = {"device_id": self.register(), "notification_id": self.invite().pk}

        def open_alert():
            return self.client.post(URL + "/open", click, format="json")

        self.assertTrue(open_alert().json()["allowed"])
        self.client.force_authenticate(None)
        self.assertEqual(open_alert().status_code, 401)
        self.client.force_authenticate(self.other)
        self.assertFalse(open_alert().json()["allowed"])
        self.client.force_authenticate(self.user)
        self.invitation.delete()
        self.assertFalse(open_alert().json()["allowed"])
