from datetime import date, datetime
from unittest.mock import patch

from ai.models import AIActionDraft
from trips.services import create_trip

from .fixtures import ScenarioCase, busy_timeline


class TripDates(ScenarioCase):
    def setUp(self):
        self.use_trip("2027-12-03", "2027-12-10")

    def use_trip(self, start, end):
        self.trip = create_trip(
            captain=self.captain, name="Trip dates", destination="Da Nang",
            start_date=date.fromisoformat(start), end_date=date.fromisoformat(end),
            timezone="Asia/Ho_Chi_Minh",
        )

    def repair(self, prompt):
        self.replay(prompt, expected_tools=["create_timeline_activity"])
        draft = AIActionDraft.objects.get(trip=self.trip, interaction__prompt=prompt)
        self.assertEqual(draft.status, "NEEDS_INFO")
        self.assertEqual(draft.required_confirmation, "CAPTAIN")
        return draft

    def test_calendar_day_is_not_an_ordinal(self):
        for reference, expected in (
            ("ngày 5/12", "2027-12-05"),
            ("ngày 5 tháng 12", "2027-12-05"),
            ("ngày thứ 5", "2027-12-07"),
            ("day 5", "2027-12-07"),
        ):
            with self.subTest(reference=reference):
                draft = self.repair(f'Thêm hoạt động "Ăn tối" {reference} lúc 19:00')
                self.assertEqual(draft.payload.get("section_date"), expected)
                self.assertEqual(draft.payload["data"]["start_time"], "19:00:00")
        self.assertEqual(self.trip.timeline_sections.count(), 2)

    def test_no_guess_for_multiple_invalid_or_non_dates(self):
        for text in (
            '“Day 2”', "mỗi ngày 7 giờ", "ngày 5 người", "day 5 USD", "day 5:30",
            "ngày 5.000 đồng", "ngày 5 000 VND", "day 5 hours",
            "ngày 5/13", "ngày 5/12/27", "ngày 5 tháng 12 năm 2028", "ngày 5-12-2027",
            "2027-12-11", "day 9", "day 3 and day 4", "day 3 to 5",
            "ngày 5/12 và ngày 7/12", "ngày 5/12 đến 7/12", "day 4 or 2027-02-29",
            "2027-12-05 through 2027-12-06", "ngày 5/12 hoặc day 4",
            "từ 5 đến ngày 8/12", "ngày 5/12 lúc 19:00 hoặc mai", "ngày 5/12 hay mai",
            "ngày 5/12 hoặc là mai", "mai lúc 19:00 hoặc ngày 5/12",
        ):
            with self.subTest(text=text):
                draft = self.repair(f'Add activity {text}')
                self.assertFalse({"section_date", "section_id"} & draft.payload.keys())
                self.assertIn("section_id", [field["name"] for field in draft.missing_fields])

    def test_calendar_day_in_a_limited_read_and_a_sparse_draft(self):
        activities = busy_timeline(self.trip)
        late = self.trip.timeline_sections.create(section_date=date(2027, 12, 6), label="Dinner")
        visit = activities[-1]
        visit.section = late
        visit.save(update_fields=["section"])
        context = self.replay("Ngày 6/12 có gì?", expected_tools=["respond_to_user"])
        sections = context["timeline"]["sections"]
        self.assertEqual([len(s["activities"]) for s in sections], [119, 0, 1])
        self.assertEqual(sections[-1]["activities"][0]["id"], str(visit.pk))
        draft = self.repair('Thêm hoạt động "Day 5" ngày 6 tháng 12 năm 2027')
        self.assertEqual(draft.payload["section_id"], str(late.pk))
        self.assertEqual(draft.payload["data"]["title"], "Day 5")

    def test_unique_year_and_leap_day(self):
        for start, end, reference, expected in (
            ("2027-12-30", "2028-01-04", "ngày 2/1", "2028-01-02"),
            ("2027-12-30", "2028-01-04", "on 2/1", None),
            ("2027-12-30", "2029-01-04", "ngày 2/1", None),
            ("2027-12-30", "2029-01-04", "ngày 2/1/2029", "2029-01-02"),
            ("2028-02-25", "2028-03-02", "ngày 29/2", "2028-02-29"),
            ("2027-02-25", "2027-03-02", "ngày 29/2", None),
        ):
            with self.subTest(reference=reference, start=start, end=end):
                self.use_trip(start, end)
                draft = self.repair(f'Add activity "Market" {reference}')
                self.assertNotIn("section_id", draft.payload)
                self.assertEqual(draft.payload.get("section_date"), expected)

    def test_relative_day_uses_the_same_trip_clock_as_retrieval(self):
        for instant, prompt in (
            ("2027-12-04T16:59Z", "Add activity tomorrow"),
            ("2027-12-04T17:00Z", "Thêm hoạt động hôm nay"),
        ):
            with self.subTest(prompt=prompt), patch("ai.agent.context.datetime") as clock:
                clock.now.side_effect = lambda tz: datetime.fromisoformat(instant).astimezone(tz)
                draft = self.repair(prompt)
                clock.now.assert_called_once()
                self.assertEqual(draft.payload.get("section_date"), "2027-12-05")
