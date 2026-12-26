from __future__ import annotations

from datetime import timedelta
from functools import partial
from uuid import uuid4
from unittest.mock import patch

from django.db import connection
from django.test import TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APITestCase

from chat.models import ChatMessage, ChatMessageHiddenForUser
from chat.services import (
    ChatChangeSequenceExhaustedError,
    ChatInvalidContentError,
    add_reaction,
    delete_message_for_everyone,
    build_chat_message_ws_payload,
    build_visible_chat_event_for_viewer,
    list_chat_messages,
    send_chat_message,
)
from realtime.services import WebSocketSessionExpiredError
from test_helpers import create_completed_user, create_trip_with_captain
from trips.models import (
    CHAT_CHANGE_SEQUENCE_MAX,
    MemberStatus,
    TripMember,
    TripRole,
    TripStatus,
)
from trips.services import TripNotFoundError, TripTerminalError

TEST_CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels.layers.InMemoryChannelLayer",
    },
}


_make_trip = partial(create_trip_with_captain, name="Chat Trip")


def _add_member(trip, user):
    return TripMember.objects.create(
        trip=trip,
        user=user,
        role=TripRole.MEMBER,
        status=MemberStatus.ACTIVE,
    )


def _make_message(trip, sender, content, created_at):
    message = ChatMessage.objects.create(
        trip=trip,
        sender=sender,
        sender_display_name_snapshot=sender.display_name,
        sender_identify_tag_snapshot=sender.identify_tag,
        content=content,
        client_message_id=uuid4(),
    )
    ChatMessage.objects.filter(pk=message.pk).update(created_at=created_at)
    message.refresh_from_db()
    return message


class SendChatMessageServiceTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap@example.com", "captain", "CAP001")
        self.member = create_completed_user("mem@example.com", "member", "MEM001")
        self.other = create_completed_user("other@example.com", "other", "OTH001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)

    def test_send_chat_message_creates_message_with_snapshots(self):
        client_message_id = uuid4()

        message, created = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="  Hello trip  ",
            client_message_id=client_message_id,
        )

        self.assertTrue(created)
        self.assertEqual(message.content, "Hello trip")
        self.assertEqual(message.client_message_id, client_message_id)
        self.assertEqual(message.sender_display_name_snapshot, self.member.display_name)
        self.assertEqual(message.sender_identify_tag_snapshot, self.member.identify_tag)
        self.assertEqual(message.change_sequence, 1)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.chat_change_sequence, 1)
        self.assertEqual(ChatMessage.objects.count(), 1)

    def test_idempotent_retry_returns_existing_message(self):
        client_message_id = uuid4()
        first, first_created = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="Hello once",
            client_message_id=client_message_id,
        )

        second, second_created = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="Hello twice",
            client_message_id=client_message_id,
        )

        self.assertTrue(first_created)
        self.assertFalse(second_created)
        self.assertEqual(first.id, second.id)
        self.assertEqual(second.content, "Hello once")
        self.assertEqual(first.change_sequence, 1)
        self.assertEqual(second.change_sequence, 1)
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.chat_change_sequence, 1)
        self.assertEqual(ChatMessage.objects.count(), 1)

    def test_each_new_message_allocates_next_trip_sequence(self):
        first, _ = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="First sequence",
            client_message_id=uuid4(),
        )
        second, _ = send_chat_message(
            user=self.captain,
            trip_id=self.trip.id,
            content="Second sequence",
            client_message_id=uuid4(),
        )

        self.assertEqual((first.change_sequence, second.change_sequence), (1, 2))
        self.trip.refresh_from_db()
        self.assertEqual(self.trip.chat_change_sequence, 2)

    def test_non_member_gets_trip_not_found(self):
        with self.assertRaises(TripNotFoundError):
            send_chat_message(
                user=self.other,
                trip_id=self.trip.id,
                content="No access",
                client_message_id=uuid4(),
            )

    def test_terminal_trip_rejects_new_message(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])

        with self.assertRaises(TripTerminalError):
            send_chat_message(
                user=self.member,
                trip_id=self.trip.id,
                content="Too late",
                client_message_id=uuid4(),
            )

    def test_idempotent_retry_after_terminal_returns_existing_message(self):
        client_message_id = uuid4()
        first, first_created = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="Sent before terminal",
            client_message_id=client_message_id,
        )
        self.trip.status = TripStatus.COMPLETED
        self.trip.save(update_fields=["status"])

        second, second_created = send_chat_message(
            user=self.member,
            trip_id=self.trip.id,
            content="Retry after terminal",
            client_message_id=client_message_id,
        )

        self.assertTrue(first_created)
        self.assertFalse(second_created)
        self.assertEqual(first.id, second.id)
        self.assertEqual(second.content, "Sent before terminal")
        self.assertEqual(ChatMessage.objects.count(), 1)

    def test_blank_content_rejected(self):
        with self.assertRaises(ChatInvalidContentError):
            send_chat_message(
                user=self.member,
                trip_id=self.trip.id,
                content="   ",
                client_message_id=uuid4(),
            )

    def test_sequence_exhaustion_rejects_create_without_partial_write(self):
        self.trip.chat_change_sequence = CHAT_CHANGE_SEQUENCE_MAX
        self.trip.save(update_fields=["chat_change_sequence"])

        with self.assertRaises(ChatChangeSequenceExhaustedError):
            send_chat_message(
                user=self.member,
                trip_id=self.trip.id,
                content="Cannot allocate",
                client_message_id=uuid4(),
            )

        self.trip.refresh_from_db()
        self.assertEqual(
            self.trip.chat_change_sequence,
            CHAT_CHANGE_SEQUENCE_MAX,
        )
        self.assertFalse(ChatMessage.objects.exists())


class ListChatMessagesServiceTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("cap-list@example.com", "caplist", "CLT001")
        self.member = create_completed_user("mem-list@example.com", "memlist", "MLT001")
        self.other = create_completed_user("other-list@example.com", "othlist", "OLT001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)
        base = timezone.now()
        self.messages = [
            _make_message(self.trip, self.member, "one", base + timedelta(seconds=1)),
            _make_message(self.trip, self.member, "two", base + timedelta(seconds=2)),
            _make_message(self.trip, self.member, "three", base + timedelta(seconds=3)),
            _make_message(self.trip, self.member, "four", base + timedelta(seconds=4)),
        ]

    def test_history_returns_descending_page_and_cursor(self):
        page = list_chat_messages(user=self.member, trip_id=self.trip.id, limit=2)

        self.assertEqual([m["content"] for m in page["results"]], ["four", "three"])
        self.assertIsNotNone(page["next_cursor"])

        next_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            cursor=page["next_cursor"],
            limit=2,
        )
        self.assertEqual([m["content"] for m in next_page["results"]], ["two", "one"])
        self.assertIsNone(next_page["next_cursor"])

    def test_cursor_ranges_keep_ties_and_bound_the_message_scan(self):
        timestamp = self.messages[0].created_at
        ChatMessage.objects.filter(trip=self.trip).update(
            created_at=timestamp, updated_at=timestamp, change_sequence=7,
        )
        first, second, anchor, last = sorted(message.id for message in self.messages)
        history = list_chat_messages(user=self.member, trip_id=self.trip.id, limit=2)
        self.assertEqual(
            [row["id"] for row in history["results"]], [str(last), str(anchor)],
        )

        for params, bound, expected in [
            ({"cursor": history["next_cursor"]}, '"created_at" <=', [second, first]),
            ({"since": anchor}, '"created_at" >=', [last]),
            (
                {"updated_since": timestamp, "updated_since_id": anchor},
                '"updated_at" >=',
                [last],
            ),
            (
                {"changed_since": 7, "changed_since_id": anchor},
                '"change_sequence" >=',
                [last],
            ),
        ]:
            with self.subTest(bound=bound):
                with CaptureQueriesContext(connection) as queries:
                    page = list_chat_messages(user=self.member, trip_id=self.trip.id, **params)
                self.assertEqual(
                    [row["id"] for row in page["results"]], [str(pk) for pk in expected],
                )
                self.assertTrue(any(f'"chat_chatmessage".{bound}' in q["sql"] for q in queries))

    def test_gap_fill_returns_ascending_with_has_more(self):
        page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            since=self.messages[0].id,
            limit=2,
        )

        self.assertEqual([m["content"] for m in page["results"]], ["two", "three"])
        self.assertTrue(page["has_more"])

        next_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            since=page["results"][-1]["id"],
            limit=2,
        )
        self.assertEqual([m["content"] for m in next_page["results"]], ["four"])
        self.assertFalse(next_page["has_more"])

    @patch("chat.services._push_reaction_update")
    def test_updated_since_returns_existing_message_mutations(self, mock_push):
        before_update = timezone.now()

        add_reaction(
            user=self.captain,
            trip_id=self.trip.id,
            message_id=self.messages[0].id,
            emoji="👍",
        )

        page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            updated_since=before_update,
            limit=10,
        )

        self.assertEqual([m["content"] for m in page["results"]], ["one"])
        self.assertEqual(page["results"][0]["reactions"][0]["emoji"], "👍")
        self.assertFalse(page["has_more"])

    def test_updated_since_id_paginates_same_timestamp_mutations(self):
        same_updated_at = timezone.now()
        ChatMessage.objects.filter(
            pk__in=[message.pk for message in self.messages]
        ).update(updated_at=same_updated_at)
        before_updates = same_updated_at - timedelta(seconds=1)

        first_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            updated_since=before_updates,
            limit=1,
        )
        second_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            updated_since=first_page["results"][-1]["updated_at"],
            updated_since_id=first_page["results"][-1]["id"],
            limit=10,
        )

        returned_ids = {
            first_page["results"][0]["id"],
            *[message["id"] for message in second_page["results"]],
        }
        self.assertEqual(returned_ids, {str(message.id) for message in self.messages})
        self.assertTrue(first_page["has_more"])
        self.assertFalse(second_page["has_more"])

    @patch("chat.services._push_reaction_update")
    def test_changed_since_catches_equal_and_backward_updated_at(self, mock_push):
        same_time = timezone.now()
        with patch("chat.services.timezone.now", return_value=same_time):
            first = add_reaction(
                user=self.captain,
                trip_id=self.trip.id,
                message_id=self.messages[0].id,
                emoji="👍",
            )
            second = add_reaction(
                user=self.captain,
                trip_id=self.trip.id,
                message_id=self.messages[0].id,
                emoji="😂",
            )

        equal_time_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            changed_since=first["change_sequence"],
            limit=10,
        )
        self.assertEqual(
            [message["id"] for message in equal_time_page["results"]],
            [str(self.messages[0].id)],
        )
        self.assertEqual(
            equal_time_page["results"][0]["change_sequence"],
            second["change_sequence"],
        )

        backward_time = same_time - timedelta(days=1)
        with patch("chat.services.timezone.now", return_value=backward_time):
            third = add_reaction(
                user=self.captain,
                trip_id=self.trip.id,
                message_id=self.messages[0].id,
                emoji="😮",
            )

        backward_time_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            changed_since=second["change_sequence"],
            limit=10,
        )
        self.assertEqual(
            [message["id"] for message in backward_time_page["results"]],
            [str(self.messages[0].id)],
        )
        self.assertEqual(
            backward_time_page["results"][0]["change_sequence"],
            third["change_sequence"],
        )

    def test_changed_since_id_paginates_duplicate_legacy_sequence_losslessly(self):
        duplicate_sequence = 7
        ordered_messages = sorted(self.messages[:2], key=lambda message: message.id)
        ChatMessage.objects.filter(
            pk__in=[message.pk for message in ordered_messages]
        ).update(change_sequence=duplicate_sequence)
        ChatMessage.objects.filter(pk=self.messages[2].pk).update(
            change_sequence=duplicate_sequence + 1
        )

        first_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            changed_since=duplicate_sequence - 1,
            limit=1,
        )
        second_page = list_chat_messages(
            user=self.member,
            trip_id=self.trip.id,
            changed_since=first_page["results"][-1]["change_sequence"],
            changed_since_id=first_page["results"][-1]["id"],
            limit=10,
        )

        returned_ids = [
            first_page["results"][0]["id"],
            *[message["id"] for message in second_page["results"]],
        ]
        self.assertEqual(
            returned_ids,
            [
                str(ordered_messages[0].id),
                str(ordered_messages[1].id),
                str(self.messages[2].id),
            ],
        )
        self.assertTrue(first_page["has_more"])
        self.assertFalse(second_page["has_more"])

    def test_non_member_cannot_list(self):
        with self.assertRaises(TripNotFoundError):
            list_chat_messages(user=self.other, trip_id=self.trip.id)

    def _assert_reinvited_member_can_read_full_history(self, status):
        first_membership = TripMember.objects.get(trip=self.trip, user=self.member)
        first_membership.status = status
        first_membership.left_at = timezone.now()
        first_membership.save(update_fields=["status", "left_at"])
        TripMember.objects.create(
            trip=self.trip,
            user=self.member,
            role=TripRole.MEMBER,
            status=MemberStatus.ACTIVE,
        )

        page = list_chat_messages(user=self.member, trip_id=self.trip.id, limit=10)

        self.assertEqual(
            [m["content"] for m in page["results"]],
            ["four", "three", "two", "one"],
        )

    def test_reinvited_removed_member_can_read_full_chat_history(self):
        self._assert_reinvited_member_can_read_full_history(MemberStatus.REMOVED)

    def test_reinvited_left_member_can_read_full_chat_history(self):
        self._assert_reinvited_member_can_read_full_history(MemberStatus.LEFT)


@override_settings(CHANNEL_LAYERS=TEST_CHANNEL_LAYERS)
class ChatMessagePushTests(TransactionTestCase):

    def test_new_message_pushes_after_commit(self):
        captain = create_completed_user("push-cap@example.com", "pushcap", "PCA001")
        member = create_completed_user("push-mem@example.com", "pushmem", "PME001")
        trip = _make_trip(captain)
        _add_member(trip, member)

        with patch("chat.services.async_to_sync") as mock_async_to_sync:
            mock_send = mock_async_to_sync.return_value
            message, created = send_chat_message(
                user=member,
                trip_id=trip.id,
                content="Push me",
                client_message_id=uuid4(),
            )

        self.assertTrue(created)
        mock_async_to_sync.assert_called_once()
        mock_send.assert_called_once()
        self.assertEqual(mock_send.call_args[0][0], f"trip_chat_{trip.id}")
        self.assertEqual(mock_send.call_args[0][1]["type"], "chat_message_push")
        self.assertEqual(
            mock_send.call_args[0][1]["data"]["message"]["id"],
            str(message.id),
        )
        self.assertEqual(
            mock_send.call_args[0][1]["data"]["message"]["change_sequence"],
            message.change_sequence,
        )

    def test_idempotent_retry_does_not_push_again(self):
        captain = create_completed_user("retry-cap@example.com", "retrycap", "RCA001")
        member = create_completed_user("retry-mem@example.com", "retrymem", "RME001")
        trip = _make_trip(captain)
        _add_member(trip, member)
        client_message_id = uuid4()

        send_chat_message(
            user=member,
            trip_id=trip.id,
            content="First",
            client_message_id=client_message_id,
        )

        with patch("chat.services.async_to_sync") as mock_async_to_sync:
            _message, created = send_chat_message(
                user=member,
                trip_id=trip.id,
                content="Retry",
                client_message_id=client_message_id,
            )

        self.assertFalse(created)
        mock_async_to_sync.assert_not_called()

    def test_idempotent_retry_after_terminal_does_not_push_again(self):
        captain = create_completed_user("retry-term-cap@example.com", "rtcap", "RTC001")
        member = create_completed_user("retry-term-mem@example.com", "rtmem", "RTM001")
        trip = _make_trip(captain)
        _add_member(trip, member)
        client_message_id = uuid4()

        send_chat_message(
            user=member,
            trip_id=trip.id,
            content="Created before terminal",
            client_message_id=client_message_id,
        )
        trip.status = TripStatus.COMPLETED
        trip.save(update_fields=["status"])

        with patch("chat.services.async_to_sync") as mock_async_to_sync:
            _message, created = send_chat_message(
                user=member,
                trip_id=trip.id,
                content="Retry after terminal",
                client_message_id=client_message_id,
            )

        self.assertFalse(created)
        mock_async_to_sync.assert_not_called()


# -------- Sender avatar_url Tests --------

import io
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image as PILImage
from accounts.services import update_avatar
from chat.services import build_chat_message_payload


class ChatSenderAvatarUrlTests(APITestCase):
    """Sender avatar resolves at read time (not snapshotted)."""

    def setUp(self):
        self.captain = create_completed_user("ch_cap@example.com", "chcap", "CHC001")
        self.sender = create_completed_user("ch_snd@example.com", "chsnd", "CHS001")
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.sender)
        self.message = _make_message(
            self.trip,
            self.sender,
            "hello",
            timezone.now(),
        )

    def test_sender_payload_has_avatar_url_null_when_no_avatar(self):
        message = ChatMessage.objects.select_related("sender").get(pk=self.message.pk)
        payload = build_chat_message_payload(message)
        self.assertIn("avatar_url", payload["sender"])
        self.assertIsNone(payload["sender"]["avatar_url"])

    def test_sender_payload_avatar_url_reflects_current_user_record(self):
        buf = io.BytesIO()
        PILImage.new("RGB", (256, 256), "purple").save(buf, format="JPEG")
        update_avatar(
            self.sender,
            SimpleUploadedFile("a.jpg", buf.getvalue(), content_type="image/jpeg"),
        )
        message = ChatMessage.objects.select_related("sender").get(pk=self.message.pk)
        payload = build_chat_message_payload(message)
        self.assertTrue(payload["sender"]["avatar_url"].startswith("/media/avatars/"))

    def test_sender_payload_avatar_url_is_null_when_sender_deleted(self):
        self.sender.delete()
        message = ChatMessage.objects.select_related("sender").get(pk=self.message.pk)
        payload = build_chat_message_payload(message)
        self.assertIsNone(payload["sender"]["avatar_url"])
        self.assertTrue(payload["sender"]["display_name"])


class VisibleChatEventQueryTests(APITestCase):
    """Every socket in a trip chat runs this check for each push, one after another."""

    def setUp(self):
        self.sender = create_completed_user("fan-sender@example.com", "fansender", "FNS001")
        self.viewer = create_completed_user("fan-viewer@example.com", "fanviewer", "FNV001")
        self.trip = _make_trip(self.sender)
        _add_member(self.trip, self.viewer)
        self.message, _ = send_chat_message(
            user=self.sender, trip_id=self.trip.id, content="Noon", client_message_id=uuid4(),
        )
        self.event = build_chat_message_ws_payload(self.message)

    def test_new_message_needs_one_query_and_is_personalized_in_memory(self):
        with self.assertNumQueries(1):
            sender_view = build_visible_chat_event_for_viewer(self.event, self.sender)
        with self.assertNumQueries(1):
            viewer_view = build_visible_chat_event_for_viewer(self.event, self.viewer)
        self.assertTrue(sender_view["message"]["can_delete_for_everyone"])
        self.assertFalse(viewer_view["message"]["can_delete_for_everyone"])
        self.assertEqual({**viewer_view["message"], "can_delete_for_everyone": True},
                         sender_view["message"])
        self.assertFalse(self.event["message"]["can_delete_for_everyone"])

    def test_the_same_query_revokes_access_promptly(self):
        ChatMessageHiddenForUser.objects.create(message=self.message, user=self.viewer)
        with self.assertNumQueries(1):
            self.assertIsNone(build_visible_chat_event_for_viewer(self.event, self.viewer))

        delete_message_for_everyone(user=self.sender, trip_id=self.trip.id, message_id=self.message.id)
        with self.assertNumQueries(1):
            self.assertIsNone(build_visible_chat_event_for_viewer(self.event, self.sender))

        TripMember.objects.filter(trip=self.trip, user=self.viewer).update(status=MemberStatus.LEFT)
        with self.assertNumQueries(1), self.assertRaises(TripNotFoundError):
            build_visible_chat_event_for_viewer(self.event, self.viewer)

        stale_session = type(self.sender).objects.get(pk=self.sender.pk)
        type(self.sender).objects.filter(pk=self.sender.pk).update(auth_version=stale_session.auth_version + 1)
        with self.assertNumQueries(1), self.assertRaises(WebSocketSessionExpiredError):
            build_visible_chat_event_for_viewer(self.event, stale_session)
