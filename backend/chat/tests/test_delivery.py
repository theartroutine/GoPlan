import asyncio
from concurrent.futures import ThreadPoolExecutor
from copy import copy
from threading import Barrier, Event
from unittest.mock import patch
from uuid import uuid4

from asgiref.sync import async_to_sync
from channels.db import database_sync_to_async
from django.db import DataError, connection
from django.test import TransactionTestCase
from django.utils import timezone

from accounts.models import User
from chat import delivery
from chat.models import ChatMessage, ChatMessageHiddenForUser
from chat.services import build_chat_message_ws_payload, read_chat_viewers
from realtime.services import WebSocketSessionExpiredError
from test_helpers import create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import TripNotFoundError


async def concurrent(*calls):
    return await asyncio.gather(*calls, return_exceptions=True)


class ChatDeliveryTests(TransactionTestCase):
    def setUp(self):
        self.sender = create_completed_user("sender@example.test", "sender", "SND001")
        self.member = create_completed_user("viewer@example.test", "viewer", "VWR001")
        self.trip = create_trip_with_captain(self.sender)
        self.membership = TripMember.objects.create(
            trip=self.trip, user=self.member, role=TripRole.MEMBER, status=MemberStatus.ACTIVE,
        )
        self.message = ChatMessage.objects.create(trip=self.trip, sender=self.sender, content="Hi")
        self.event = build_chat_message_ws_payload(self.message)

    def push(self, user):
        return delivery.visible_chat_event(self.event, user)

    def test_one_statement_per_bounded_group_and_fresh_read_on_repeat(self):
        statements = []

        def count(execute, sql, params, many, context):
            statements.append(sql)
            return execute(sql, params, many, context)

        stale = copy(self.member)
        stale.auth_version -= 1
        for size in (2, 100, delivery._MAX_VIEWERS + 1):
            with self.subTest(size=size), connection.execute_wrapper(count):
                statements.clear()
                sender, expired, *members = async_to_sync(concurrent)(
                    self.push(self.sender), self.push(stale),
                    *(self.push(self.member) for _ in range(size - 2)),
                )
                self.assertEqual(len(statements), 1 if size <= delivery._MAX_VIEWERS else 2)
                self.assertIsInstance(expired, WebSocketSessionExpiredError)
                self.assertTrue(sender["message"]["can_delete_for_everyone"])
                self.assertTrue(all(result == self.event for result in members))
                self.assertFalse(self.event["message"]["can_delete_for_everyone"])

    def test_queued_reads_follow_committed_changes_in_both_directions(self):
        def revoke(*args):
            ChatMessageHiddenForUser.objects.create(message=self.message, user=self.sender)
            TripMember.objects.filter(pk=self.membership.pk).update(status=MemberStatus.REMOVED)
            return read_chat_viewers(*args)

        with patch.object(delivery, "read_chat_viewers", side_effect=revoke) as read:
            hidden, removed = async_to_sync(concurrent)(self.push(self.sender), self.push(self.member))
            read.assert_called_once()
        self.assertIsNone(hidden)
        self.assertIsInstance(removed, TripNotFoundError)

        TripMember.objects.filter(pk=self.membership.pk).update(status=MemberStatus.ACTIVE)
        ChatMessageHiddenForUser.objects.filter(message=self.message).delete()
        sender, member = async_to_sync(concurrent)(self.push(self.sender), self.push(self.member))
        self.assertTrue(sender["message"]["can_delete_for_everyone"])
        self.assertEqual(member, self.event)

        def delete_and_sign_out(*args):
            ChatMessage.objects.filter(pk=self.message.pk).update(deleted_for_everyone_at=timezone.now())
            User.objects.filter(pk=self.member.pk).update(auth_version=self.member.auth_version + 1)
            return read_chat_viewers(*args)

        with patch.object(delivery, "read_chat_viewers", side_effect=delete_and_sign_out):
            deleted, expired = async_to_sync(concurrent)(self.push(self.sender), self.push(self.member))
        self.assertIsNone(deleted)
        self.assertIsInstance(expired, WebSocketSessionExpiredError)

    def test_membership_and_session_changes_while_the_database_thread_is_busy(self):
        removed = create_completed_user("removed@example.test", "removed", "REM001")
        membership = TripMember.objects.create(
            trip=self.trip, user=removed, role=TripRole.MEMBER, status=MemberStatus.ACTIVE,
        )
        current = copy(self.member)
        current.auth_version += 1
        queued = Event()

        @database_sync_to_async
        def revoke():
            self.assertTrue(queued.wait(5))
            TripMember.objects.filter(pk=membership.pk).update(status=MemberStatus.REMOVED)
            User.objects.filter(pk=current.pk).update(auth_version=current.auth_version)

        async def deliver():
            # Hold the same thread-sensitive executor used by the visibility query.
            change = asyncio.create_task(revoke())
            viewers = (self.sender, removed, self.member, current)
            tasks = [asyncio.create_task(self.push(viewer)) for viewer in viewers]
            await asyncio.sleep(0)
            queued.set()
            await change
            return await concurrent(*tasks)

        with patch.object(delivery, "read_chat_viewers", wraps=read_chat_viewers) as read:
            sender, kicked, expired, allowed = async_to_sync(deliver)()
            read.assert_called_once()
        self.assertTrue(sender["message"]["can_delete_for_everyone"])
        self.assertIsInstance(kicked, TripNotFoundError)
        self.assertIsInstance(expired, WebSocketSessionExpiredError)
        self.assertEqual(allowed, self.event)

    def test_typing_and_messages_check_live_profile_and_session(self):
        for field in ("email_verified", "is_profile_completed", "is_active"):
            User.objects.filter(pk=self.member.pk).update(**{field: False})
            expected = WebSocketSessionExpiredError if field == "is_active" else TripNotFoundError
            results = async_to_sync(concurrent)(
                delivery.ensure_typing_access(self.member, str(self.trip.pk)), self.push(self.member),
            )
            for result in results:
                self.assertIsInstance(result, expected)
            User.objects.filter(pk=self.member.pk).update(**{field: True})

    async def test_different_keys_payloads_and_individual_failures_stay_separate(self):
        missing = {**self.event, "message": {**self.event["message"], "id": str(uuid4())}}
        elsewhere = {**self.event, "trip_id": str(uuid4())}
        bad = {**self.event, "message": {**self.event["message"], "delete_for_everyone_until": "2026-02-31T12:00:00"}}
        other = {**self.event, "message": {**self.event["message"], "content": "Another snapshot"}}
        result, absent, denied, failed, separate = await concurrent(
            self.push(self.member), delivery.visible_chat_event(missing, self.member),
            delivery.visible_chat_event(elsewhere, self.member),
            delivery.visible_chat_event(bad, self.sender), delivery.visible_chat_event(other, self.member),
        )
        self.assertEqual(result, self.event)
        self.assertIsNone(absent)
        self.assertIsInstance(denied, TripNotFoundError)
        self.assertIsInstance(failed, ValueError)
        self.assertEqual(separate, other)

    async def test_cancelled_waiter_does_not_cancel_peer(self):
        first = asyncio.create_task(self.push(self.sender))
        second = asyncio.create_task(self.push(self.member))
        await asyncio.sleep(0)
        first.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await first
        self.assertEqual(await second, self.event)

    def test_sql_failure_is_confined_to_one_group_and_the_next_read_recovers(self):
        failed = False

        def fail_one_statement(execute, sql, params, many, context):
            nonlocal failed
            if not failed and self.message.pk in (params or ()):
                failed = True
                return execute("SELECT 1 / 0", None, False, context)
            return execute(sql, params, many, context)

        async def deliver():
            first, second, typing = await concurrent(
                self.push(self.sender), self.push(self.member),
                delivery.ensure_typing_access(self.member, str(self.trip.pk)),
            )
            self.assertIsInstance(first, DataError)
            self.assertIsInstance(second, DataError)
            self.assertIsNone(typing)
            self.assertFalse(delivery._pending)
            self.assertFalse(delivery._running)

            await database_sync_to_async(ChatMessageHiddenForUser.objects.create)(
                message=self.message, user=self.member,
            )
            sender, hidden = await concurrent(self.push(self.sender), self.push(self.member))
            self.assertTrue(sender["message"]["can_delete_for_everyone"])
            self.assertIsNone(hidden)

        with connection.execute_wrapper(fail_one_statement):
            async_to_sync(deliver)()

    async def test_later_push_cannot_join_a_read_already_in_progress(self):
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        release = Event()

        def pause_after_read(*args):
            rows = read_chat_viewers(*args)
            if not release.is_set():
                ChatMessageHiddenForUser.objects.create(message=self.message, user=self.member)
                loop.call_soon_threadsafe(started.set)
                self.assertTrue(release.wait(5))
            return rows

        with patch.object(delivery, "read_chat_viewers", side_effect=pause_after_read):
            first = asyncio.create_task(self.push(self.member))
            try:
                await asyncio.wait_for(started.wait(), 5)
                second = asyncio.create_task(self.push(self.member))
                await asyncio.sleep(0)
            finally:
                release.set()
            self.assertEqual(await first, self.event)
            self.assertIsNone(await second)

    def test_overlapping_event_loops_never_share_tasks(self):
        joined = Barrier(2, timeout=5)

        async def deliver():
            task = asyncio.create_task(self.push(self.member))
            await asyncio.sleep(0)
            joined.wait()  # Both loops have enqueued their read.
            return await task

        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(asyncio.run, deliver()) for _ in range(2)]
            self.assertEqual([job.result() for job in jobs], [self.event, self.event])

    def test_full_registry_falls_back_to_individual_visibility_reads(self):
        messages = ChatMessage.objects.bulk_create([
            ChatMessage(trip=self.trip, sender=self.sender, content="Hi")
            for _ in range(delivery._MAX_BATCHES)
        ])
        events = [
            {**self.event, "message": {**self.event["message"], "id": str(message.pk)}}
            for message in messages
        ]
        ChatMessageHiddenForUser.objects.create(message=self.message, user=self.member)
        stale = copy(self.sender)
        stale.auth_version -= 1

        with patch.object(delivery, "read_chat_viewers", wraps=read_chat_viewers) as read:
            *groups, sender, hidden, expired = async_to_sync(concurrent)(
                *(delivery.visible_chat_event(event, self.member) for event in events),
                self.push(self.sender), self.push(self.member), self.push(stale),
            )

        self.assertEqual(groups, events)
        fallback = [call.args[2] for call in read.call_args_list if call.args[1] == self.message.pk]
        self.assertCountEqual(fallback, [[self.sender.pk], [self.member.pk], [self.sender.pk]])
        self.assertTrue(sender["message"]["can_delete_for_everyone"])
        self.assertIsNone(hidden)
        self.assertIsInstance(expired, WebSocketSessionExpiredError)
        self.assertFalse(delivery._pending)
        self.assertFalse(delivery._running)
