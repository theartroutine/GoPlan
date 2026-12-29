from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone as dt_timezone
from unittest.mock import patch

from django.core.management import call_command
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APITestCase

from notifications.models import Notification, NotificationType
from test_helpers import auth_headers as _auth, create_completed_user
from trips.models import (
    MemberStatus,
    TimelineActivityReminder,
    TimelineActivityStatus,
    TimelineActivityTimeMode,
    TripMember,
    TripRole,
    TripStatus,
)
from trips.services import create_timeline_activity, patch_section, patch_timeline_activity, update_trip
from trips.tests.timeline_helpers import make_timeline_activity, make_timeline_section, make_trip_with_timeline


# Reminder generation skips offsets whose due time is already in the past
# (services.replace_unsent_activity_reminders compares against timezone.now()).
# The fixtures pin the trip to 2026-06-01, so any test that expects reminders
# to exist must freeze "now" before that date or it becomes a time bomb.
FROZEN_NOW = datetime(2026, 5, 31, 12, 0, tzinfo=dt_timezone.utc)


def _frozen_now(now=FROZEN_NOW):
    return patch("trips.services.reminder_schedule.timezone", **{"now.return_value": now})


class TimelineReminderGenerationTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.trip = make_trip_with_timeline(
            captain=self.captain,
            start_date=date(2026, 6, 1),
            end_date=date(2026, 6, 1),
            timezone="Asia/Ho_Chi_Minh",
        )
        self.section = self.trip.timeline_sections.get(section_date=date(2026, 6, 1))

    def test_create_timed_activity_generates_timezone_correct_reminders(self):
        with _frozen_now() as clock:
            activity = create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Bus to Da Lat",
                    "time_mode": TimelineActivityTimeMode.AT_TIME,
                    "start_time": time(9, 0),
                    "system_type": "TRANSPORTATION",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [120, 30],
                },
            )

        clock.now.assert_called_once_with()
        reminders = list(activity.reminders.order_by("-offset_minutes_before"))
        self.assertEqual([r.offset_minutes_before for r in reminders], [120, 30])
        self.assertEqual(
            reminders[0].due_at_utc,
            datetime(2026, 6, 1, 0, 0, tzinfo=dt_timezone.utc),
        )
        self.assertEqual(
            reminders[1].due_at_utc,
            datetime(2026, 6, 1, 1, 30, tzinfo=dt_timezone.utc),
        )

    def test_create_skips_expired_reminder_offsets(self):
        now = datetime(2026, 6, 1, 2, 0, tzinfo=dt_timezone.utc)

        with _frozen_now(now):
            activity = create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Late breakfast",
                    "time_mode": TimelineActivityTimeMode.AT_TIME,
                    "start_time": time(8, 0),
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
            )

        self.assertEqual(activity.reminders.count(), 0)
        call_command("dispatch_timeline_reminders")
        self.assertEqual(
            Notification.objects.filter(type=NotificationType.TRIP_TIMELINE_REMINDER).count(),
            0,
        )

    def test_create_all_day_activity_rejects_reminders_through_service(self):
        with self.assertRaises(ValidationError):
            create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Free day",
                    "time_mode": TimelineActivityTimeMode.ALL_DAY,
                    "start_time": None,
                    "end_time": None,
                    "system_type": "FREE_TIME",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
            )

        self.assertEqual(TimelineActivityReminder.objects.count(), 0)

    def test_create_flexible_activity_rejects_reminders_through_service(self):
        with self.assertRaises(ValidationError):
            create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Free time",
                    "time_mode": TimelineActivityTimeMode.FLEXIBLE,
                    "start_time": None,
                    "end_time": None,
                    "system_type": "FREE_TIME",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
            )

        self.assertEqual(TimelineActivityReminder.objects.count(), 0)

    def test_patch_start_time_regenerates_unsent_reminders_only(self):
        with _frozen_now():
            activity = create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Breakfast",
                    "time_mode": TimelineActivityTimeMode.AT_TIME,
                    "start_time": time(9, 0),
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [120, 30],
                },
            )
        sent = activity.reminders.get(offset_minutes_before=30)
        sent.sent_at = timezone.now()
        sent.save(update_fields=["sent_at"])

        with _frozen_now():
            patch_timeline_activity(
                self.trip.id,
                activity.id,
                actor=self.captain,
                data={"start_time": time(10, 0)},
            )

        sent_reminders = list(activity.reminders.filter(sent_at__isnull=False))
        unsent_reminders = list(activity.reminders.filter(sent_at__isnull=True))
        self.assertEqual(len(sent_reminders), 1)
        self.assertEqual(sent_reminders[0].offset_minutes_before, 30)
        self.assertEqual(len(unsent_reminders), 1)
        self.assertEqual(unsent_reminders[0].offset_minutes_before, 120)
        self.assertEqual(
            unsent_reminders[0].due_at_utc,
            datetime(2026, 6, 1, 1, 0, tzinfo=dt_timezone.utc),
        )

    def test_patch_start_time_skips_expired_reminder_offsets(self):
        before_due = datetime(2026, 5, 31, 12, 0, tzinfo=dt_timezone.utc)
        after_new_due = datetime(2026, 6, 1, 0, 45, tzinfo=dt_timezone.utc)

        with _frozen_now(before_due):
            activity = create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Breakfast",
                    "time_mode": TimelineActivityTimeMode.AT_TIME,
                    "start_time": time(9, 0),
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
            )
        self.assertEqual(activity.reminders.filter(sent_at__isnull=True).count(), 1)

        with _frozen_now(after_new_due):
            patch_timeline_activity(
                self.trip.id,
                activity.id,
                actor=self.captain,
                data={"start_time": time(8, 0)},
            )

        self.assertFalse(activity.reminders.filter(sent_at__isnull=True).exists())

    def test_section_label_preserves_reminder_and_date_change_reschedules_it(self):
        activity = make_timeline_activity(trip=self.trip, section=self.section)
        due = datetime(2026, 6, 1, 1, 30, tzinfo=dt_timezone.utc)
        original = TimelineActivityReminder.objects.create(
            activity=activity, offset_minutes_before=30, due_at_utc=due,
        )
        with _frozen_now():
            patch_section(self.trip.pk, self.section.pk, actor=self.captain, label="Arrival")
            self.assertEqual(activity.reminders.get(), original)
            _, section = patch_section(
                self.trip.pk, self.section.pk, actor=self.captain, section_date=date(2026, 6, 2),
            )

        self.assertEqual(section.label, "Arrival")
        self.assertEqual(activity.reminders.get().due_at_utc, due + timedelta(days=1))

    def test_trip_timezone_change_regenerates_unsent_reminders(self):
        with _frozen_now():
            activity = create_timeline_activity(
                self.trip.id,
                self.section.id,
                actor=self.captain,
                data={
                    "title": "Museum",
                    "time_mode": TimelineActivityTimeMode.AT_TIME,
                    "start_time": time(9, 0),
                    "system_type": "SIGHTSEEING",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
            )

            update_trip(self.trip, actor=self.captain, timezone="UTC")

        reminder = activity.reminders.get()
        self.assertEqual(
            reminder.due_at_utc,
            datetime(2026, 6, 1, 8, 30, tzinfo=dt_timezone.utc),
        )

    def test_timezone_and_day_edits_preserve_dst_reminder_times(self):
        # Keep ZoneInfo's pre-transition offset for a gap and first occurrence for a fold.
        # Subtract elapsed minutes in UTC even when the reminder crosses the transition.
        for day, start, due, next_due in [
            (date(2027, 3, 14), time(2, 30), time(7), time(6)),
            (date(2027, 3, 14), time(3, 15), time(6, 45), time(6, 45)),
            (date(2027, 11, 7), time(1, 30), time(5), time(6)),
            (date(2027, 11, 7), time(2, 15), time(6, 45), time(6, 45)),
        ]:
            with self.subTest(day=day, start=start), _frozen_now():
                trip = make_trip_with_timeline(
                    captain=self.captain, start_date=day, end_date=day, timezone="UTC",
                )
                section = trip.timeline_sections.get()
                activity = make_timeline_activity(trip=trip, section=section, start_time=start)
                activity.reminders.create(
                    offset_minutes_before=30,
                    due_at_utc=datetime.combine(day, start, dt_timezone.utc) - timedelta(minutes=30),
                )

                update_trip(trip, actor=self.captain, timezone="America/New_York")
                self.assertEqual(
                    activity.reminders.get().due_at_utc, datetime.combine(day, due, dt_timezone.utc),
                )

                tomorrow = day + timedelta(days=1)
                patch_section(trip.pk, section.pk, actor=self.captain, section_date=tomorrow)
                self.assertEqual(
                    activity.reminders.get().due_at_utc, datetime.combine(tomorrow, next_due, dt_timezone.utc),
                )

    def test_timezone_change_batches_only_pending_offsets(self):
        activities = [
            make_timeline_activity(trip=self.trip, section=self.section)
            for _ in range(12)
        ]
        other = make_trip_with_timeline(captain=self.captain)
        untouched = make_timeline_activity(trip=other, section=other.timeline_sections.first())
        original = untouched.reminders.create(offset_minutes_before=30, due_at_utc=FROZEN_NOW)

        def reminder_queries(queries):
            return [
                query["sql"].split()[0] for query in queries
                if TimelineActivityReminder._meta.db_table in query["sql"]
            ]

        with _frozen_now(), CaptureQueriesContext(connection) as empty:
            update_trip(self.trip, actor=self.captain, timezone="UTC")
        self.assertEqual(reminder_queries(empty), ["SELECT"])

        offsets = [120, 30, 15]
        TimelineActivityReminder.objects.bulk_create([
            TimelineActivityReminder(activity=activity, offset_minutes_before=offset, due_at_utc=FROZEN_NOW)
            for activity in activities for offset in offsets
        ])
        with _frozen_now(), CaptureQueriesContext(connection) as populated:
            update_trip(self.trip, actor=self.captain, timezone="Asia/Tokyo")
        self.assertEqual(reminder_queries(populated), ["SELECT", "DELETE", "INSERT"])
        self.assertEqual(len(populated), len(empty) + 2)
        start = datetime(2026, 6, 1, tzinfo=dt_timezone.utc)
        self.assertCountEqual(
            TimelineActivityReminder.objects.filter(activity__trip=self.trip).values_list(
                "activity_id", "offset_minutes_before", "due_at_utc",
            ),
            [(a.pk, offset, start - timedelta(minutes=offset)) for a in activities for offset in offsets],
        )
        self.assertEqual(untouched.reminders.get(), original)

    def test_section_change_keeps_sent_collisions_and_drops_ineligible_offsets(self):
        activity = make_timeline_activity(
            trip=self.trip, section=self.section, time_mode=TimelineActivityTimeMode.TIME_RANGE,
            end_time=time(10),
        )
        unsupported = make_timeline_activity(
            trip=self.trip, section=self.section, time_mode=TimelineActivityTimeMode.ALL_DAY, start_time=None,
        )
        sibling = make_timeline_activity(trip=self.trip, section=make_timeline_section(trip=self.trip))
        untouched = sibling.reminders.create(offset_minutes_before=30, due_at_utc=FROZEN_NOW)
        unsupported.reminders.create(offset_minutes_before=30, due_at_utc=FROZEN_NOW)
        new_start = datetime(2026, 6, 2, 2, tzinfo=dt_timezone.utc)
        sent = activity.reminders.create(
            offset_minutes_before=30, due_at_utc=new_start - timedelta(minutes=30), sent_at=FROZEN_NOW,
        )
        history = activity.reminders.create(
            offset_minutes_before=45, due_at_utc=FROZEN_NOW, sent_at=FROZEN_NOW,
        )
        for offset in [120, 60, 30, 15]:
            activity.reminders.create(offset_minutes_before=offset, due_at_utc=FROZEN_NOW)
        activity.reminders.create(offset_minutes_before=15, due_at_utc=FROZEN_NOW + timedelta(hours=1))

        with _frozen_now(new_start - timedelta(hours=1)):
            patch_section(self.trip.pk, self.section.pk, actor=self.captain, section_date=date(2026, 6, 2))

        self.assertCountEqual(activity.reminders.filter(sent_at=FROZEN_NOW), [sent, history])
        pending = activity.reminders.get(sent_at=None)
        self.assertEqual(pending.offset_minutes_before, 15)
        self.assertEqual(pending.due_at_utc, new_start - timedelta(minutes=15))
        self.assertFalse(unsupported.reminders.exists())
        self.assertEqual(sibling.reminders.get(), untouched)

    def test_timeline_response_returns_configured_offsets(self):
        url = f"/api/trips/{self.trip.id}/timeline/sections/{self.section.id}/activities"
        with _frozen_now():
            response = self.client.post(
                url,
                {
                    "title": "Coffee",
                    "time_mode": "AT_TIME",
                    "start_time": "09:00:00",
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [120, 30],
                },
                format="json",
                **_auth(self.captain),
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["activity"]["reminder_offsets_minutes"], [120, 30])

    def test_sent_offsets_are_not_serialized_or_recreated_after_removal(self):
        url = f"/api/trips/{self.trip.id}/timeline/sections/{self.section.id}/activities"
        with _frozen_now():
            create_response = self.client.post(
                url,
                {
                    "title": "Coffee",
                    "time_mode": "AT_TIME",
                    "start_time": "09:00:00",
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [30],
                },
                format="json",
                **_auth(self.captain),
            )
        self.assertEqual(create_response.status_code, 201)
        activity_id = create_response.data["activity"]["id"]
        self.assertEqual(
            TimelineActivityReminder.objects.filter(activity_id=activity_id).count(),
            1,
        )
        TimelineActivityReminder.objects.filter(activity_id=activity_id).update(
            sent_at=timezone.now()
        )

        with _frozen_now():
            remove_response = self.client.patch(
                f"/api/trips/{self.trip.id}/timeline/activities/{activity_id}",
                {"reminder_offsets_minutes": []},
                format="json",
                **_auth(self.captain),
            )
        self.assertEqual(remove_response.status_code, 200)
        self.assertEqual(remove_response.data["activity"]["reminder_offsets_minutes"], [])

        with _frozen_now():
            edit_response = self.client.patch(
                f"/api/trips/{self.trip.id}/timeline/activities/{activity_id}",
                {"start_time": "10:00:00"},
                format="json",
                **_auth(self.captain),
            )
        self.assertEqual(edit_response.status_code, 200)
        self.assertEqual(edit_response.data["activity"]["reminder_offsets_minutes"], [])
        self.assertFalse(
            TimelineActivityReminder.objects.filter(
                activity_id=activity_id,
                sent_at__isnull=True,
            ).exists()
        )

    def test_flexible_activity_rejects_reminders_through_api(self):
        url = f"/api/trips/{self.trip.id}/timeline/sections/{self.section.id}/activities"
        response = self.client.post(
            url,
            {
                "title": "Free time",
                "time_mode": "FLEXIBLE",
                "start_time": None,
                "end_time": None,
                "system_type": "FREE_TIME",
                "location_mode": "MANUAL",
                "reminder_offsets_minutes": [30],
            },
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("reminder_offsets_minutes", response.data)

    def test_patch_all_day_activity_rejects_reminders_through_service(self):
        activity = create_timeline_activity(
            self.trip.id,
            self.section.id,
            actor=self.captain,
            data={
                "title": "Free day",
                "time_mode": TimelineActivityTimeMode.ALL_DAY,
                "start_time": None,
                "end_time": None,
                "system_type": "FREE_TIME",
                "location_mode": "MANUAL",
            },
        )

        with self.assertRaises(ValidationError):
            patch_timeline_activity(
                self.trip.id,
                activity.id,
                actor=self.captain,
                data={"reminder_offsets_minutes": [30]},
            )

        self.assertEqual(activity.reminders.count(), 0)

    def test_patch_to_flexible_clears_unsent_reminders_and_serialized_offsets(self):
        url = f"/api/trips/{self.trip.id}/timeline/sections/{self.section.id}/activities"
        with _frozen_now():
            create_response = self.client.post(
                url,
                {
                    "title": "Coffee",
                    "time_mode": "AT_TIME",
                    "start_time": "09:00:00",
                    "system_type": "FOOD",
                    "location_mode": "MANUAL",
                    "reminder_offsets_minutes": [120, 30],
                },
                format="json",
                **_auth(self.captain),
            )
        self.assertEqual(create_response.status_code, 201)
        activity_id = create_response.data["activity"]["id"]
        self.assertEqual(
            TimelineActivityReminder.objects.filter(
                activity_id=activity_id,
                sent_at__isnull=True,
            ).count(),
            2,
        )

        patch_response = self.client.patch(
            f"/api/trips/{self.trip.id}/timeline/activities/{activity_id}",
            {"time_mode": "FLEXIBLE"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(patch_response.status_code, 200)
        self.assertEqual(patch_response.data["activity"]["time_mode"], "FLEXIBLE")
        self.assertIsNone(patch_response.data["activity"]["start_time"])
        self.assertIsNone(patch_response.data["activity"]["end_time"])
        self.assertEqual(patch_response.data["activity"]["reminder_offsets_minutes"], [])
        self.assertFalse(
            TimelineActivityReminder.objects.filter(
                activity_id=activity_id,
                sent_at__isnull=True,
            ).exists()
        )


class TimelineReminderDispatchTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.member = create_completed_user("member@example.com", "member", "MEM001")
        self.removed = create_completed_user("removed@example.com", "removed", "REM001")
        self.trip = make_trip_with_timeline(
            captain=self.captain,
            members=[self.member],
            start_date=date(2026, 6, 1),
            end_date=date(2026, 6, 1),
            timezone="UTC",
        )
        TripMember.objects.create(
            trip=self.trip,
            user=self.removed,
            role=TripRole.MEMBER,
            status=MemberStatus.REMOVED,
        )
        self.section = self.trip.timeline_sections.get(section_date=date(2026, 6, 1))

    def _activity_with_due_reminder(self, *, trip_status=TripStatus.PLANNING, activity_status=TimelineActivityStatus.UPCOMING):
        self.trip.status = trip_status
        self.trip.save(update_fields=["status"])
        activity = make_timeline_activity(
            trip=self.trip,
            section=self.section,
            title="Board train",
            time_mode=TimelineActivityTimeMode.AT_TIME,
            start_time=(timezone.now() + timedelta(minutes=5)).time(),
            status=activity_status,
            location_label="Central station",
        )
        return TimelineActivityReminder.objects.create(
            activity=activity,
            offset_minutes_before=30,
            due_at_utc=timezone.now() - timedelta(minutes=1),
        )

    def test_due_reminder_notifies_each_active_member_once(self):
        reminder = self._activity_with_due_reminder()

        call_command("dispatch_timeline_reminders")
        reminder.refresh_from_db()

        self.assertIsNotNone(reminder.sent_at)
        notifications = Notification.objects.filter(type=NotificationType.TRIP_TIMELINE_REMINDER)
        self.assertEqual(notifications.count(), 2)
        self.assertEqual(
            {n.recipient_id for n in notifications},
            {self.captain.id, self.member.id},
        )
        payload = notifications.first().payload
        self.assertEqual(payload["trip_id"], str(self.trip.id))
        self.assertEqual(payload["trip_name"], self.trip.name)
        self.assertEqual(payload["trip_timezone"], self.trip.timezone)
        self.assertEqual(payload["activity_id"], str(reminder.activity_id))
        self.assertEqual(payload["activity_title"], "Board train")
        self.assertEqual(payload["section_label"], self.section.label)
        self.assertEqual(payload["activity_date"], "2026-06-01")
        self.assertEqual(payload["location_label"], "Central station")

        call_command("dispatch_timeline_reminders")
        self.assertEqual(Notification.objects.filter(type=NotificationType.TRIP_TIMELINE_REMINDER).count(), 2)

    def test_terminal_trip_does_not_emit_reminder(self):
        reminder = self._activity_with_due_reminder(trip_status=TripStatus.COMPLETED)

        call_command("dispatch_timeline_reminders")
        reminder.refresh_from_db()

        self.assertIsNone(reminder.sent_at)
        self.assertEqual(Notification.objects.count(), 0)

    def test_cancelled_activity_does_not_emit_reminder(self):
        reminder = self._activity_with_due_reminder(activity_status=TimelineActivityStatus.CANCELLED)

        call_command("dispatch_timeline_reminders")
        reminder.refresh_from_db()

        self.assertIsNone(reminder.sent_at)
        self.assertEqual(Notification.objects.count(), 0)

    def test_done_activity_does_not_emit_reminder(self):
        reminder = self._activity_with_due_reminder(activity_status=TimelineActivityStatus.DONE)

        call_command("dispatch_timeline_reminders")
        reminder.refresh_from_db()

        self.assertIsNone(reminder.sent_at)
        self.assertEqual(Notification.objects.count(), 0)
