from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from unittest.mock import patch

from rest_framework.test import APITestCase

from test_helpers import auth_headers as _auth, create_completed_user
from trips.models import (
    TimelineActivityReminder,
    TimelineCustomType,
    TimelineSection,
    TripStatus,
)
from trips.tests.timeline_helpers import (
    make_timeline_activity,
    make_timeline_section,
    make_trip_with_timeline,
)


class TimelineSectionCrudTests(APITestCase):

    def setUp(self):
        self.captain = create_completed_user("captain@example.com", "captain", "CAP001")
        self.member = create_completed_user("member@example.com", "member", "MEM001")
        self.trip = make_trip_with_timeline(
            captain=self.captain,
            members=[self.member],
            start_date=date(2026, 6, 1),
            end_date=date(2026, 6, 3),
        )

    def _sections_url(self):
        return f"/api/trips/{self.trip.id}/timeline/sections"

    def _detail_url(self, section_id):
        return f"/api/trips/{self.trip.id}/timeline/sections/{section_id}"

    # -------- Create --------

    def test_captain_creates_extra_day_201(self):
        res = self.client.post(
            self._sections_url(),
            {"section_date": "2026-05-31", "label": "Day 0 - Preparation"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 201)
        section = res.data["section"]
        self.assertNotIn("kind", section)
        self.assertEqual(section["section_date"], "2026-05-31")
        self.assertEqual(section["label"], "Day 0 - Preparation")
        self.assertTrue(section["is_label_custom"])
        self.assertEqual(section["position"], 0)
        self.assertFalse(section["is_in_trip_range"])

    def test_create_day_rejects_existing_date(self):
        res = self.client.post(
            self._sections_url(),
            {"section_date": "2026-06-01", "label": "Morning special"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "SECTION_DATE_CONFLICT")

    def test_member_cannot_create_section_403(self):
        res = self.client.post(
            self._sections_url(),
            {"section_date": "2026-05-31", "label": "Day 0"},
            format="json",
            **_auth(self.member),
        )
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.data["error_code"], "NOT_CAPTAIN")

    def test_terminal_trip_blocks_section_create_409(self):
        self.trip.status = TripStatus.COMPLETED
        self.trip.save()
        res = self.client.post(
            self._sections_url(),
            {"section_date": "2026-05-31", "label": "Day 0"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "TRIP_TERMINAL")

    # -------- Patch --------

    def test_patch_label_has_constant_queries_and_preserves_activity_payload(self):
        self.client.force_authenticate(self.captain)
        custom = TimelineCustomType.objects.create(trip=self.trip, name="Train", normalized_name="train")
        for section, count in zip(self.trip.timeline_sections.all(), (1, 30), strict=True):
            start = datetime.combine(section.section_date, time(2), timezone.utc)
            activities = [
                make_timeline_activity(
                    trip=self.trip, section=section, position=i, custom_type=custom,
                    assignee_user=self.member,
                )
                for i in reversed(range(count))
            ]
            for offset in (15, 120, 30):
                TimelineActivityReminder.objects.create(
                    activity=activities[0], offset_minutes_before=offset,
                    due_at_utc=start - timedelta(minutes=offset), sent_at=start if offset == 30 else None,
                )

            # Seven statements plus the test transaction's savepoint and release.
            with self.subTest(count=count), self.assertNumQueries(9):
                response = self.client.patch(self._detail_url(section.id), {"label": "Rail"}, format="json")
            self.assertEqual(response.status_code, 200)
            payload = response.json()["section"]
            rows = payload["activities"]
            self.assertEqual([row["id"] for row in rows], [str(a.id) for a in reversed(activities)])
            self.assertEqual(rows[-1]["reminder_offsets_minutes"], [120, 15])
            self.assertEqual(rows[-1]["activity_type"]["id"], str(custom.id))
            self.assertEqual(rows[-1]["assignee"]["id"], str(self.member.id))

            with self.assertNumQueries(5):
                timeline = self.client.get(f"/api/trips/{self.trip.id}/timeline").json()
            expected = next(s for s in timeline["sections"] if s["id"] == str(section.id))
            # Section mutations omit the viewer-specific permissions used by GET.
            for row in expected["activities"]:
                self.assertTrue(row["capabilities"]["can_edit"])
                row["capabilities"] = {"can_edit": False, "can_delete": False, "can_update_status": False}
            self.assertEqual(payload, expected)

    def test_member_cannot_patch_section(self):
        section = self.trip.timeline_sections.first()
        response = self.client.patch(
            self._detail_url(section.id), {"label": "Rail"}, format="json", **_auth(self.member),
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["error_code"], "NOT_CAPTAIN")

    def test_patch_date_returns_only_reminders_still_pending_after_rescheduling(self):
        section = self.trip.timeline_sections.get(section_date=self.trip.start_date)
        activity = make_timeline_activity(trip=self.trip, section=section, assignee_user=self.member)
        start = datetime(2026, 6, 1, 2, tzinfo=timezone.utc)
        for offset in (120, 15):
            TimelineActivityReminder.objects.create(
                activity=activity, offset_minutes_before=offset, due_at_utc=start - timedelta(minutes=offset),
            )
        # Moving the activity back one day puts only the two-hour reminder in the past.
        with patch("trips.services.reminder_schedule.timezone") as clock:
            clock.now.return_value = datetime(2026, 5, 31, 1, tzinfo=timezone.utc)
            response = self.client.patch(
                self._detail_url(section.id), {"section_date": "2026-05-31"},
                format="json", **_auth(self.captain),
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["section"]["activities"][0]["reminder_offsets_minutes"], [15])
        self.assertEqual(activity.reminders.get().due_at_utc, start - timedelta(days=1, minutes=15))

    def test_patch_day_label_marks_custom(self):
        section = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))
        res = self.client.patch(
            self._detail_url(section.id),
            {"label": "Arrival and check-in"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 200)
        self.assertNotIn("kind", res.data["section"])
        self.assertTrue(res.data["section"]["is_label_custom"])
        self.assertEqual(res.data["section"]["label"], "Arrival and check-in")

    def test_patch_day_to_free_outside_date_does_not_recreate_original_date(self):
        section = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))

        res = self.client.patch(
            self._detail_url(section.id),
            {"section_date": "2026-05-31"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(res.status_code, 200)
        self.assertNotIn("kind", res.data["section"])
        self.assertEqual(res.data["section"]["section_date"], "2026-05-31")
        self.assertEqual(res.data["section"]["label"], "Day 1")
        self.assertTrue(res.data["section"]["is_label_custom"])
        self.assertFalse(res.data["section"]["is_in_trip_range"])
        self.assertFalse(
            TimelineSection.objects.filter(trip=self.trip, section_date=date(2026, 6, 1)).exists()
        )

    def test_patch_day_to_missing_in_range_date_keeps_existing_label(self):
        target = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 2))
        target.delete()
        source = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))

        res = self.client.patch(
            self._detail_url(source.id),
            {"section_date": "2026-06-02"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(res.status_code, 200)
        self.assertNotIn("kind", res.data["section"])
        self.assertEqual(res.data["section"]["section_date"], "2026-06-02")
        self.assertEqual(res.data["section"]["label"], "Day 1")
        self.assertTrue(res.data["section"]["is_label_custom"])
        self.assertTrue(res.data["section"]["is_in_trip_range"])
        self.assertFalse(
            TimelineSection.objects.filter(trip=self.trip, section_date=date(2026, 6, 1)).exists()
        )

    def test_patch_custom_day_with_day_label_keeps_custom(self):
        section = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))
        section.label = "Arrival and check-in"
        section.is_label_custom = True
        section.save(update_fields=["label", "is_label_custom"])

        res = self.client.patch(
            self._detail_url(section.id),
            {"label": "Day 1"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 200)
        self.assertNotIn("kind", res.data["section"])
        self.assertEqual(res.data["section"]["label"], "Day 1")
        self.assertTrue(res.data["section"]["is_label_custom"])
        section.refresh_from_db()
        self.assertEqual(section.label, "Day 1")
        self.assertTrue(section.is_label_custom)

    def test_patch_extra_in_range_day_with_day_label_keeps_custom(self):
        section = TimelineSection.objects.create(
            trip=self.trip,
            section_date=date(2026, 6, 3),
            label="Free day",
            is_label_custom=True,
            position=0,
        )

        res = self.client.patch(
            self._detail_url(section.id),
            {"label": "Day 3"},
            format="json",
            **_auth(self.captain),
        )

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["section"]["label"], "Day 3")
        self.assertTrue(res.data["section"]["is_label_custom"])
        section.refresh_from_db()
        self.assertEqual(section.label, "Day 3")
        self.assertTrue(section.is_label_custom)

    def test_patch_extra_day_allows_section_date(self):
        section = make_timeline_section(
            trip=self.trip,
            section_date=date(2026, 5, 30),
            label="Day -1",
            position=0,
        )
        res = self.client.patch(
            self._detail_url(section.id),
            {"section_date": "2026-05-31", "label": "Pre-trip"},
            format="json",
            **_auth(self.captain),
        )
        self.assertEqual(res.status_code, 200)
        self.assertNotIn("kind", res.data["section"])
        self.assertEqual(res.data["section"]["section_date"], "2026-05-31")
        self.assertEqual(res.data["section"]["label"], "Pre-trip")

    # -------- Delete --------

    def test_delete_empty_section_200(self):
        section = make_timeline_section(
            trip=self.trip, section_date=date(2026, 5, 30), label="x", position=0
        )
        res = self.client.delete(self._detail_url(section.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 200)
        self.assertFalse(TimelineSection.objects.filter(pk=section.id).exists())

    def test_delete_non_empty_section_409(self):
        section = make_timeline_section(
            trip=self.trip, section_date=date(2026, 5, 30), label="x", position=0
        )
        make_timeline_activity(trip=self.trip, section=section, title="a")
        res = self.client.delete(self._detail_url(section.id), **_auth(self.captain))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["error_code"], "SECTION_NOT_EMPTY")

    def test_member_cannot_delete_section_403(self):
        section = make_timeline_section(
            trip=self.trip, section_date=date(2026, 5, 30), label="x", position=0
        )
        res = self.client.delete(self._detail_url(section.id), **_auth(self.member))
        self.assertEqual(res.status_code, 403)

    def test_delete_empty_in_range_day_200(self):
        section = TimelineSection.objects.get(trip=self.trip, section_date=date(2026, 6, 1))

        res = self.client.delete(self._detail_url(section.id), **_auth(self.captain))

        self.assertEqual(res.status_code, 200)
        self.assertFalse(TimelineSection.objects.filter(pk=section.id).exists())
