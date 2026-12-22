from datetime import date, time, timedelta
from decimal import Decimal
from uuid import uuid4

from asgiref.sync import async_to_sync
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from django.conf import settings
from django.db import connection, transaction
from django.test import TransactionTestCase, override_settings

from checklists.services import change_task, create_task
from expenses.services import create_expense
from polls.services import PollConflict, close_poll, create_poll, vote
from realtime.tests.test_consumers import (
    TEST_CHANNEL_LAYERS, _build_application, _increment_auth_version, _issue_ws_ticket,
)
from realtime.trip_tabs import trip_group
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import (
    TripDateRangeError, TripPermissionError, cancel_trip, complete_trip, start_trip,
    create_custom_type, create_timeline_activity, create_timeline_day, create_trip,
    delete_section, delete_timeline_activity, patch_section, patch_timeline_activity,
    update_timeline_activity_status, update_trip,
)


@override_settings(CHANNEL_LAYERS=TEST_CHANNEL_LAYERS)
class TripTabSocketTests(TransactionTestCase):
    def setUp(self):
        self.captain = create_completed_user("captain@example.test", "captain", "CAP001")
        self.reader = create_completed_user("reader@example.test", "reader", "REA001")
        self.trip = create_trip(
            captain=self.captain, name="Trip", destination="Bay",
            start_date=date.today(), end_date=date.today(),
        )
        self.membership = TripMember.objects.create(trip=self.trip, user=self.reader, role=TripRole.MEMBER)
        self.key = {"trip_id": str(self.trip.pk)}

    async def subscribe(self):
        socket = WebsocketCommunicator(
            _build_application(), "ws/realtime",
            subprotocols=[settings.WS_SUBPROTOCOL, await _issue_ws_ticket(self.reader)],
        )
        self.assertTrue((await socket.connect())[0])
        await socket.send_json_to({"type": "trip.subscribe", **self.key})
        self.assertEqual(await socket.receive_json_from(), {"type": "trip.subscribed", **self.key})
        return socket

    @database_sync_to_async
    def write(self, rollback=False):
        with transaction.atomic():
            create_expense(trip_id=self.trip.pk, actor=self.captain, title="Private", total_amount=Decimal("120"))
            transaction.set_rollback(rollback)

    async def test_only_committed_changes_reach_subscriber(self):
        socket = await self.subscribe()
        await self.write(rollback=True)
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await self.write()
        self.assertEqual(await socket.receive_json_from(), {
            "type": "trip.invalidated", **self.key, "domain": "expenses",
        })
        await database_sync_to_async(create_custom_type)(self.trip.pk, actor=self.captain, name="Secret")
        self.assertEqual(await socket.receive_json_from(), {
            "type": "trip.invalidated", **self.key, "domain": "timeline",
        })
        await socket.send_json_to({"type": "trip.unsubscribe", **self.key})
        await socket.send_json_to({"type": "ping"})
        self.assertEqual(await socket.receive_json_from(), {"type": "pong"})
        await self.write()
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    async def test_budget_changes_refresh_expenses_without_sending_amounts(self):
        socket = await self.subscribe()
        for budget in [Decimal("0"), None]:
            await self.edit(budget_estimate=budget)
            self.assertEqual(await socket.receive_json_from(), {
                "type": "trip.invalidated", **self.key, "domain": "expenses",
            })
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    @database_sync_to_async
    def edit(self, *, actor=None, rollback=False, **fields):
        with transaction.atomic():
            update_trip(self.trip, actor=actor or self.captain, **fields)
            transaction.set_rollback(rollback)

    async def test_each_real_detail_edit_sends_one_trip_hint(self):
        # The web client rereads detail, timeline and expenses for "trip", so an
        # extra "expenses" or "timeline" hint would only repeat those reads.
        socket = await self.subscribe()
        later = date.today() + timedelta(days=4)
        for fields in [
            {"name": "Renamed"},
            {"destination": "Hill", "destination_provider_id": "here:hill", "destination_lat": Decimal("16.047079")},
            {"cover_image_url": "/media/trip-covers/hill.jpg"},
            {"end_date": later},
            {"description": "Private plans"},
            {"timezone": "Asia/Tokyo"},
            {"currency_code": "USD"},
            {"name": "Again", "timezone": "UTC", "currency_code": "VND", "budget_estimate": Decimal("500")},
        ]:
            with self.subTest(fields=list(fields)):
                await self.edit(rollback=True, **fields)
                self.assertTrue(await socket.receive_nothing(timeout=0.1))
                await self.edit(**fields)
                self.assertEqual(await socket.receive_json_from(), {
                    "type": "trip.invalidated", **self.key, "domain": "trip",
                })
                await self.edit(**fields)
                self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    async def test_rejected_detail_edits_send_no_hint(self):
        socket = await self.subscribe()
        with self.assertRaises(TripPermissionError):
            await self.edit(actor=self.reader, name="Hijacked")
        with self.assertRaises(TripDateRangeError):
            await self.edit(name="Backwards", end_date=date.today() - timedelta(days=1))
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    async def test_timeline_writes_and_member_status_share_the_same_private_hint(self):
        socket = await self.subscribe()
        trip_id = self.trip.pk

        async def changed(service, *args, **kwargs):
            result = await database_sync_to_async(service)(trip_id, *args, **kwargs)
            self.assertEqual(await socket.receive_json_from(), {
                "type": "trip.invalidated", **self.key, "domain": "timeline",
            })
            return result

        captain = self.captain
        _, day = await changed(
            create_timeline_day, actor=captain, section_date=date.today() + timedelta(days=3), label="Tour",
        )
        await changed(patch_section, day.pk, actor=captain, label="Market")
        activity = await changed(create_timeline_activity, day.pk, actor=captain, data={
            "title": "Train", "time_mode": "AT_TIME", "start_time": time(9),
            "assignee_scope": "EVERYONE", "system_type": "TRANSPORTATION",
        })
        await changed(patch_timeline_activity, activity.pk, actor=captain, data={"reminder_offsets_minutes": [30]})
        await changed(update_timeline_activity_status, activity.pk, actor=self.reader, status="IN_PROGRESS")
        await database_sync_to_async(update_timeline_activity_status)(
            trip_id, activity.pk, actor=self.reader, status="IN_PROGRESS",
        )
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await changed(delete_timeline_activity, activity.pk, actor=captain)
        await changed(delete_section, day.pk, actor=captain)
        await socket.disconnect()

    async def test_removed_member_is_detached_and_cannot_resubscribe(self):
        socket = await self.subscribe()
        self.membership.status = MemberStatus.REMOVED
        await database_sync_to_async(self.membership.save)()
        await self.write()
        denied = {"type": "trip.denied", **self.key}
        self.assertEqual(await socket.receive_json_from(), denied)
        await socket.send_json_to({"type": "trip.subscribe", **self.key})
        self.assertEqual(await socket.receive_json_from(), denied)
        await self.write()
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    def test_each_hint_costs_one_query_per_socket(self):
        # Channels runs socket ORM calls on one shared thread. async_to_sync
        # routes them back here, so the wrapper sees every statement.
        queries = []

        def record(execute, sql, params, many, context):
            queries.append(sql)
            return execute(sql, params, many, context)

        async def deliver():
            socket = await self.subscribe()
            try:
                queries.clear()
                await get_channel_layer().group_send(trip_group(self.trip.pk), {
                    "type": "trip_tab_push", "trip_id": str(self.trip.pk), "domain": "expenses",
                })
                self.assertEqual(await socket.receive_json_from(), {
                    "type": "trip.invalidated", **self.key, "domain": "expenses",
                })
                self.assertEqual(len(queries), 1)
            finally:
                await socket.disconnect()

        with connection.execute_wrapper(record):
            async_to_sync(deliver)()

    async def test_revoked_session_receives_no_hint(self):
        socket = await self.subscribe()
        await _increment_auth_version(self.reader)
        await self.write()
        self.assertEqual(await socket.receive_json_from(), {"type": "auth_error", "code": "auth_failed"})
        await socket.disconnect()

    @database_sync_to_async
    def plan(self, rollback):
        with transaction.atomic():
            draft = {"request_id": uuid4(), "question": "Private", "choices": ["Bay", "Hill"]}
            trip_id = self.trip.pk
            poll = create_poll(trip_id, self.captain, **draft)["polls"][0]
            create_poll(trip_id, self.captain, **draft)
            for choice in poll["choices"]:
                vote(trip_id, self.reader, poll["id"], choice_id=choice["id"])
            close_poll(trip_id, self.captain, poll["id"])
            close_poll(trip_id, self.captain, poll["id"])
            with self.assertRaises(PollConflict):
                vote(trip_id, self.reader, poll["id"], choice_id=choice["id"])

            task = create_task(trip_id, self.captain, request_id=uuid4(), title="Keys", assignee_id=None)["tasks"][0]
            change_task(trip_id, self.captain, task["id"], version=1, title="Pack", assignee_id=self.membership.pk)
            change_task(trip_id, self.reader, task["id"], version=2, done=True)
            change_task(trip_id, self.captain, task["id"], version=3, delete=True)
            start_trip(trip_id, self.captain)
            complete_trip(trip_id, self.captain)
            transaction.set_rollback(rollback)

    async def test_planning_hints_only_follow_committed_changes(self):
        socket = await self.subscribe()
        await self.plan(rollback=True)
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await self.plan(rollback=False)
        for domain in ["polls"] * 4 + ["checklist"] * 4 + ["trip"] * 2:
            self.assertEqual(await socket.receive_json_from(), {
                "type": "trip.invalidated", **self.key, "domain": domain,
            })
        self.assertTrue(await socket.receive_nothing(timeout=0.1))
        await socket.disconnect()

    async def test_cancellation_rechecks_the_trip(self):
        socket = await self.subscribe()
        await database_sync_to_async(cancel_trip)(self.trip.pk, self.captain)
        self.assertEqual(await socket.receive_json_from(), {
            "type": "trip.invalidated", **self.key, "domain": "trip",
        })
        await socket.disconnect()
