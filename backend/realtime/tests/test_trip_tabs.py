from datetime import date, time, timedelta
from decimal import Decimal

from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.conf import settings
from django.db import transaction
from django.test import TransactionTestCase, override_settings

from expenses.services import create_expense
from realtime.tests.test_consumers import (
    TEST_CHANNEL_LAYERS, _build_application, _increment_auth_version, _issue_ws_ticket,
)
from test_helpers import create_completed_user
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import (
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

    async def test_budget_and_currency_changes_refresh_expenses_without_sending_amounts(self):
        socket = await self.subscribe()
        for fields in [{"budget_estimate": Decimal("0")}, {"budget_estimate": None}, {"currency_code": "USD"}]:
            await database_sync_to_async(update_trip)(self.trip, actor=self.captain, **fields)
            self.assertEqual(await socket.receive_json_from(), {
                "type": "trip.invalidated", **self.key, "domain": "expenses",
            })
        await database_sync_to_async(update_trip)(self.trip, actor=self.captain, name="Renamed")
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

    async def test_revoked_session_receives_no_hint(self):
        socket = await self.subscribe()
        await _increment_auth_version(self.reader)
        await self.write()
        self.assertEqual(await socket.receive_json_from(), {"type": "auth_error", "code": "auth_failed"})
        await socket.disconnect()
