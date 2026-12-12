import json
from datetime import date, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from ai.agent.context import build_agent_context_bundle
from ai.agent.coverage import coverage_reply
from ai.agent.itinerary_priority import requested_dates
from ai.agent.runner import run_goplan_ai_agent
from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.models import AIActionDraft, AIInteraction, AIInteractionStatus
from chat.models import ChatMessage
from expenses.models import Expense
from test_helpers import create_completed_user
from trips.models import TimelineActivity
from trips.services import create_trip


def activities(trip, section, count):
    return TimelineActivity.objects.bulk_create([
        TimelineActivity(
            trip=trip, section=section, title=f"Stop {i}", position=i,
            time_mode="FLEXIBLE", system_type="SIGHTSEEING",
        )
        for i in range(count)
    ])


class ItineraryPriorityTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.actor = create_completed_user("priority@example.com", "priority", "PRI001")
        cls.trip = create_trip(
            captain=cls.actor, name="Priority", destination="Da Lat",
            start_date=date(2026, 12, 14), end_date=date(2026, 12, 19),
        )
        cls.first, cls.second = cls.trip.timeline_sections.all()
        cls.fifth = cls.trip.timeline_sections.create(
            section_date=date(2026, 12, 18), label="Late stops",
        )
        cls.early = activities(cls.trip, cls.first, 120)
        cls.late, = activities(cls.trip, cls.fifth, 1)

    @patch("ai.agent.runner.complete_with_tools")
    def test_runner_exposes_late_target_and_only_drafts_the_edit(self, complete):
        message = ChatMessage.objects.create(
            trip=self.trip, sender=self.actor, content="Day 1",
            client_message_id=uuid4(),
        )
        interaction = AIInteraction.objects.create(
            trip=self.trip, requested_by=self.actor, prompt_message=message,
            prompt="Rename the stop on day 5 to Lake",
            status=AIInteractionStatus.RUNNING,
            lock_expires_at=timezone.now() + timedelta(minutes=2),
        )
        complete.return_value = DeepSeekToolResult(
            text=None, usage=DeepSeekUsage(10, 5, 15), finish_reason="tool_calls",
            tool_calls=[ToolCallParsed(
                id="edit", name="update_timeline_activity",
                arguments_json=json.dumps({"activity_id": str(self.late.id), "title": "Lake"}),
            )],
        )

        result = run_goplan_ai_agent(interaction=interaction)

        complete.assert_called_once()
        messages = complete.call_args.kwargs["messages"]
        context = json.loads(messages[1]["content"].removeprefix("CONTEXT:\n"))
        sections = context["timeline"]["sections"]
        self.assertEqual([len(s["activities"]) for s in sections], [119, 0, 1])
        self.assertEqual(sections[-1]["activities"][0]["id"], str(self.late.id))
        self.assertEqual(result.drafts_created, 1)
        draft = AIActionDraft.objects.get(interaction=interaction)
        self.assertEqual(draft.required_confirmation, "CAPTAIN")
        self.assertEqual(draft.preconditions["target"]["updated_at"], self.late.updated_at.isoformat())
        self.late.refresh_from_db()
        self.assertEqual(self.late.title, "Stop 0")

    def test_sparse_dates_keep_section_metadata_and_only_included_versions(self):
        Expense.objects.bulk_create([
            Expense(
                trip=self.trip, title=f"Meal {i}", total_amount=100,
                currency_code="VND", collector=self.actor, created_by=self.actor,
            )
            for i in range(81)
        ])
        default = build_agent_context_bundle(trip=self.trip, actor=self.actor)
        self.assertEqual(set(default.target_versions["timeline_activity"]), {
            str(item.id) for item in self.early
        })
        with patch.object(TimelineActivity, "from_db", wraps=TimelineActivity.from_db) as loaded:
            bundle = build_agent_context_bundle(
                trip=self.trip, actor=self.actor, prompt="Ngày 5 có gì?",
            )
        self.assertEqual(loaded.call_count, 120)
        self.assertEqual(bundle.context["sections"], default.context["sections"])
        sections = bundle.context["timeline"]["sections"]
        self.assertEqual([s["id"] for s in sections], [
            str(self.first.id), str(self.second.id), str(self.fifth.id),
        ])
        ids = [a["id"] for s in sections for a in s["activities"]]
        self.assertEqual(ids, [str(item.id) for item in self.early[:-1]] + [str(self.late.id)])
        self.assertEqual(set(bundle.target_versions["timeline_activity"]), set(ids))
        self.assertEqual(bundle.context["coverage"]["timeline"], {
            "included": 120, "total": 121,
            "incomplete_sections": {str(self.first.id): {"included": 119, "total": 120}},
        })
        self.assertEqual(bundle.context["coverage"]["expenses"]["total"], 81)
        rows = bundle.context["expenses"]["expenses"]
        self.assertEqual(len(rows), 80)
        self.assertEqual(set(bundle.target_versions["expense"]), {row["id"] for row in rows})

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1)
    def test_uncreated_day_does_not_block_a_conditional_draft_or_use_trip_counts(self):
        for prompt in (
            "List all activities on day 3",
            "Nếu ngày 3 trống, thêm hoạt động ăn sáng",
            "List all activities on 2026-12-16",
        ):
            with self.subTest(prompt=prompt):
                bundle = build_agent_context_bundle(trip=self.trip, actor=self.actor, prompt=prompt)
                self.assertIsNone(coverage_reply(prompt=prompt, context=bundle.context, has_action=False))

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1)
    def test_tomorrow_uses_its_own_coverage_even_when_another_day_is_omitted(self):
        prompt = "List all activities tomorrow"
        with patch("ai.agent.context._now_in_trip_tz", return_value=datetime.fromisoformat(
            "2026-12-17T20:00:00+07:00",
        )):
            bundle = build_agent_context_bundle(trip=self.trip, actor=self.actor, prompt=prompt)
            self.assertIsNone(coverage_reply(prompt=prompt, context=bundle.context, has_action=False))
            activities(self.trip, self.fifth, 1)
            bundle = build_agent_context_bundle(trip=self.trip, actor=self.actor, prompt=prompt)
            reply = coverage_reply(prompt=prompt, context=bundle.context, has_action=False)
            self.assertIn("1/2 activities", reply)

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=3)
    def test_long_day_and_range_share_the_same_cap(self):
        activities(self.trip, self.fifth, 4)
        for prompt, expected, counts in (
            ("What is scheduled on 2026-12-18?", [0, 0, 3], "3/5"),
            ("List activities for days 1-5", [2, 0, 1], "3/125"),
            ("Lịch từ ngày 1 đến ngày 5", [2, 0, 1], "3/125"),
            ("Schedule 2026-12-14 through 2026-12-18", [2, 0, 1], "3/125"),
        ):
            with self.subTest(prompt=prompt):
                bundle = build_agent_context_bundle(trip=self.trip, actor=self.actor, prompt=prompt)
                sections = bundle.context["timeline"]["sections"]
                self.assertEqual([len(s["activities"]) for s in sections], expected)
                incomplete = bundle.context["coverage"]["timeline"]["incomplete_sections"]
                self.assertEqual(incomplete[str(self.fifth.id)], {"included": expected[-1], "total": 5})
                self.assertEqual(len(bundle.target_versions["timeline_activity"]), 3)
                reply = coverage_reply(prompt=prompt, context=bundle.context, has_action=False)
                self.assertIn(counts, reply)

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1)
    def test_unknown_or_ambiguous_dates_keep_the_default_slice(self):
        for prompt in (
            "Summarize the trip", "Day 3", "ngày 0", "day 7", "2026-12-31",
            "2026-02-30", "day 5-2", "ngày 5/12", "ngày 5 tháng 12",
            "At 5:00 for 5 people", "Chi 5.000.000 VND", "mỗi ngày 5 người",
            "each day 5:30", "per day 5 USD", "Birthday 5",
        ):
            with self.subTest(prompt=prompt):
                bundle = build_agent_context_bundle(trip=self.trip, actor=self.actor, prompt=prompt)
                self.assertEqual(list(bundle.target_versions["timeline_activity"]), [
                    str(self.early[0].id),
                ])

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1)
    def test_relative_days_follow_the_same_local_clock_as_context(self):
        dst_trip = create_trip(
            captain=self.actor, name="DST", destination="New York",
            start_date=date(2026, 3, 8), end_date=date(2026, 3, 9),
            timezone="America/New_York",
        )
        first, second = dst_trip.timeline_sections.all()
        activities(dst_trip, first, 1)
        late, = activities(dst_trip, second, 1)
        for trip, instant, prompt, target in (
            (self.trip, "2026-12-17T16:59Z", "Lịch ngày mai ở Đà Lạt?", self.late),
            (self.trip, "2026-12-17T17:00Z", "Hôm nay đi đâu?", self.late),
            (dst_trip, "2026-03-09T03:59Z", "Tomorrow?", late),
            (dst_trip, "2026-03-09T04:00Z", "Today?", late),
        ):
            with self.subTest(instant=instant), patch("ai.agent.context.datetime") as clock:
                clock.now.side_effect = lambda tz: datetime.fromisoformat(instant).astimezone(tz)
                bundle = build_agent_context_bundle(trip=trip, actor=self.actor, prompt=prompt)
                clock.now.assert_called_once()
                self.assertEqual(list(bundle.target_versions["timeline_activity"]), [str(target.id)])


class RequestedDateTests(SimpleTestCase):
    def test_day_references_use_calendar_dates_across_gaps(self):
        start = date(2026, 12, 14)
        fourth = date(2026, 12, 17)
        fifth = date(2026, 12, 18)
        for prompt, expected in (
            ("Ngày thứ 5", {fifth}),
            ("Day 5, 8:00 AM", {fifth}),
            ("Ngày 5, 8 giờ ăn gì?", {fifth}),
            ("Lịch trình 6 ngày 5 đêm", set()),
            ("6 days 5 nights", set()),
            ("Chị Mai ăn gì hôm nay?", {fourth}),
            ("Mai ăn gì?", {fifth}),
            ("Mai mình làm gì?", {fifth}),
            ("Từ ngày 2026-12-14 đến ngày 2026-12-18", {start, fourth, fifth}),
            ("tối nay và sáng mai", {fourth, fifth}),
            ("Day after tomorrow", set()),
            ("Ngày 3", {date(2026, 12, 16)}),
            ("Day 1 and day 5", {start, fifth}),
            ("Day 1 through 5", {start, fourth, fifth}),
            ("Từ ngày 14/12 đến 18/12", {start, fourth, fifth}),
            ("Ngày 14 tháng 12 đến ngày 18 tháng 12", {start, fourth, fifth}),
            ("Ngày 14/12 đến 19/12", set()),
            ("Từ ngày 1 đến 18/12", set()),
            ("Ngày 14/12 và 18/12", set()),
            ("Day 5 to day 0", set()),
            ("2026-12-14 to 9999-12-31", set()),
        ):
            with self.subTest(prompt=prompt):
                self.assertEqual(requested_dates(
                    prompt=prompt, start=start, end=fifth, today=fourth,
                    available={start, fourth, fifth},
                ), expected)
