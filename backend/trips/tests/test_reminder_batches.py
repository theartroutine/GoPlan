from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta, timezone
from io import StringIO
from unittest.mock import patch

from channels.layers import get_channel_layer
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection, transaction
from django.test import TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext

from notifications.models import Notification, NotificationType
from notifications.services import create_notification
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TimelineActivityReminder, TimelineActivityTimeMode
from trips.services import cancel_trip, dispatch_due_timeline_reminders, leave_trip, update_trip
from trips.tests.timeline_helpers import make_trip_with_timeline


NOW = datetime(2026, 6, 1, 1, 30, tzinfo=timezone.utc)


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class ReminderBatchTests(TransactionTestCase):
    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.member = create_completed_user("member@example.com", "member", "MEM001")
        self.trip = make_trip_with_timeline(captain=self.captain, members=[self.member])
        self.notifications = Notification.objects.filter(type=NotificationType.TRIP_TIMELINE_REMINDER)

    def _seed(self, trip, count, due=NOW):
        section = trip.timeline_sections.first()
        activities = TimelineActivity.objects.bulk_create([
            TimelineActivity(
                trip=trip, section=section, title=f"Train {i}",
                time_mode=TimelineActivityTimeMode.AT_TIME, start_time=time(9),
            )
            for i in range(count)
        ])
        return TimelineActivityReminder.objects.bulk_create([
            TimelineActivityReminder(activity=a, offset_minutes_before=30, due_at_utc=due)
            for a in activities
        ])

    def test_backlog_is_bounded_and_resumes_in_stable_order(self):
        rows = self._seed(self.trip, 503)
        TimelineActivityReminder.objects.update(created_at=NOW)
        future, = self._seed(self.trip, 1, NOW + timedelta(seconds=1))
        with CaptureQueriesContext(connection) as queries:
            count = dispatch_due_timeline_reminders(now=NOW)
        self.assertEqual(count, 200)
        sql = [query["sql"] for query in queries]
        self.assertEqual(sql.count("COMMIT"), 4)
        self.assertEqual(sum('FROM "trips_tripmember"' in q for q in sql), 4)
        self.assertQuerySetEqual(
            TimelineActivityReminder.objects.filter(sent_at=NOW).order_by("pk").values_list("pk", flat=True),
            sorted(r.pk for r in rows)[:100],
        )

        leave_trip(self.trip.pk, self.member)
        output = StringIO()
        with patch("trips.services.reminder_dispatch.timezone") as clock:
            clock.now.return_value = NOW
            call_command("dispatch_timeline_reminders", "--batch-size=50", "--max-batches=9", stdout=output)
        clock.now.assert_called_once_with()
        self.assertEqual(output.getvalue(), "Dispatched 403 timeline reminder notification(s).\n")
        self.assertEqual(dispatch_due_timeline_reminders(now=NOW), 0)
        self.assertEqual(TimelineActivityReminder.objects.get(sent_at=None), future)
        self.assertEqual(self.notifications.filter(recipient=self.member).count(), 100)
        self.assertCountEqual(
            self.notifications.filter(recipient=self.captain).values_list("payload__activity_id", flat=True),
            [str(r.activity_id) for r in rows],
        )

    def test_failed_batch_rolls_back_notifications_and_pushes_only_for_that_batch(self):
        first, = self._seed(self.trip, 1, NOW - timedelta(minutes=1))
        second, = self._seed(self.trip, 1)

        def fail_fourth(**kwargs):
            notification = create_notification(**kwargs)
            if self.notifications.count() == 4:
                self.assertEqual(pushes.call_count, 2)
                raise RuntimeError("interrupted")
            return notification

        with patch("notifications.services.get_channel_layer", wraps=get_channel_layer) as pushes:
            with patch("trips.services.reminder_dispatch.create_notification", side_effect=fail_fourth):
                with self.assertRaisesRegex(RuntimeError, "interrupted"):
                    dispatch_due_timeline_reminders(now=NOW, batch_size=1)
            self.assertEqual(pushes.call_count, 2)
            self.assertEqual(TimelineActivityReminder.objects.get(sent_at=NOW), first)
            self.assertEqual(TimelineActivityReminder.objects.get(sent_at=None), second)
            self.assertEqual(self.notifications.count(), 2)
            self.assertEqual(dispatch_due_timeline_reminders(now=NOW), 2)
            self.assertEqual(pushes.call_count, 4)
        self.assertEqual(self.notifications.count(), 4)

    def test_concurrent_dispatch_skips_claimed_and_cancelling_trips(self):
        claimed, = self._seed(self.trip, 1, NOW - timedelta(minutes=2))
        cancelling = make_trip_with_timeline(captain=self.captain)
        self._seed(cancelling, 1, NOW - timedelta(minutes=1))
        other = make_trip_with_timeline(captain=self.captain)
        self._seed(other, 1)

        def worker():
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SET lock_timeout = '2s'")
                # Only the claimed reminder should be locked, even though the
                # query also joined the activity, section and trip.
                with transaction.atomic():
                    unlocked = TimelineActivityReminder.objects.select_for_update(skip_locked=True)
                    self.assertEqual(len(list(unlocked.exclude(pk=claimed.pk))), 2)
                    self.assertEqual(list(unlocked.filter(pk=claimed.pk)), [])
                return dispatch_due_timeline_reminders(now=NOW)
            finally:
                connection.close()

        with transaction.atomic():
            self.assertEqual(dispatch_due_timeline_reminders(now=NOW, batch_size=1, max_batches=1), 2)
            cancel_trip(cancelling.pk, self.captain)
            with ThreadPoolExecutor(max_workers=1) as pool:
                self.assertEqual(pool.submit(worker).result(timeout=5), 1)
        self.assertEqual(dispatch_due_timeline_reminders(now=NOW), 0)
        self.assertCountEqual(
            self.notifications.values_list("payload__trip_id", flat=True),
            [str(self.trip.pk), str(self.trip.pk), str(other.pk)],
        )

    def test_dispatch_skips_trip_until_rescheduled_reminders_commit(self):
        self._seed(self.trip, 1)

        def worker():
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SET lock_timeout = '2s'")
                return dispatch_due_timeline_reminders(now=NOW)
            finally:
                connection.close()

        with transaction.atomic(), patch("trips.services.reminder_schedule.timezone") as clock:
            clock.now.return_value = NOW
            update_trip(self.trip, actor=self.captain, timezone="UTC")
            with ThreadPoolExecutor(max_workers=1) as pool:
                self.assertEqual(pool.submit(worker).result(timeout=5), 0)

        self.assertEqual(dispatch_due_timeline_reminders(now=NOW), 0)
        due = NOW + timedelta(hours=7)
        self.assertEqual(dispatch_due_timeline_reminders(now=due), 2)
        self.assertEqual(dispatch_due_timeline_reminders(now=due), 0)
        self.assertEqual(self.notifications.count(), 2)

    def test_invalid_limits_fail_before_dispatch(self):
        for options in ({"batch_size": 0}, {"max_batches": -1}):
            with self.assertRaises(CommandError):
                call_command("dispatch_timeline_reminders", **options)
            with self.assertRaises(ValueError):
                dispatch_due_timeline_reminders(**options)
