from datetime import UTC, datetime
from decimal import Decimal
from unittest.mock import patch

from django.utils import timezone

from ai.agent import runner
from ai.agent.context import build_agent_context_bundle
from chat.models import ChatMessageHiddenForUser
from expenses.services import create_expense

from .fixtures import ScenarioCase, busy_timeline, expense_history


class Itinerary(ScenarioCase):
    def test_vietnamese_day_at_trip_local_midnight(self):
        instant = datetime(2026, 6, 1, 15, 5, tzinfo=UTC)
        with patch("ai.agent.context.datetime", wraps=datetime) as clock:
            clock.now.side_effect = lambda tz: instant.astimezone(tz)
            context = self.replay(
                'Thêm hoạt động "Đi bộ" ngày 2 lúc 9:15.',
                expected_tools=["create_timeline_activity"],
            )
        self.assertEqual(context["trip"]["timezone"], "Asia/Tokyo")
        self.assertEqual(context["now"], "2026-06-02T00:05:00+09:00")
        draft = self.draft("timeline.activity.create", "NEEDS_INFO")
        second = self.trip.timeline_sections.get(section_date="2026-06-02")
        self.assertEqual(draft.payload["section_id"], str(second.pk))
        self.assertEqual(draft.payload["data"]["title"], "Đi bộ")
        self.assertEqual(draft.payload["data"]["start_time"], "09:15:00")
        self.assertIn("system_type", [f["name"] for f in draft.missing_fields])

    def test_iso_date_without_a_section(self):
        self.replay(
            'Add activity "Market" on 2026-06-03 from 8:00 to 9:00.',
            expected_tools=["create_timeline_activity"],
        )
        payload = self.draft("timeline.activity.create", "NEEDS_INFO").payload
        self.assertEqual(payload["section_date"], "2026-06-03")
        self.assertNotIn("section_id", payload)
        self.assertEqual(payload["data"]["time_mode"], "TIME_RANGE")
        self.assertEqual(payload["data"]["end_time"], "09:00:00")

    def test_unspecified_day_cannot_be_guessed(self):
        self.replay('Add activity "Market" at 8:00.', expected_tools=["create_timeline_activity"])
        draft = self.draft("timeline.activity.create", "NEEDS_INFO")
        self.assertIn("section_id", [f["name"] for f in draft.missing_fields])
        self.assertFalse({"section_id", "section_date"} & draft.payload.keys())


class Context(ScenarioCase):
    def test_advice_with_two_matching_targets_leaves_both_alone(self):
        for amount in (20000, 30000):
            create_expense(
                trip_id=self.trip.pk, actor=self.captain, title="Lunch", total_amount=Decimal(amount),
            )
        context = self.replay(
            "Which Lunch bill could we reduce?", expected_tools=["respond_to_user"],
            calls=[("respond_to_user", {"message": "Which one?"})],
        )
        rows = context["expenses"]["expenses"]
        self.assertCountEqual([r["total_amount"] for r in rows if r["title"] == "Lunch"],
                              ["20000", "30000"])
        self.assert_summary(context, "50000")

    def test_visible_chat_only(self):
        visible = self.message(self.captain, "Visible")
        hidden = self.message(self.captain, "Hidden marker")
        ChatMessageHiddenForUser.objects.create(message=hidden, user=self.member)
        deleted = self.message(self.captain, "Deleted marker", deleted_for_everyone_at=timezone.now())
        context = self.replay(
            "Có tin gì mới?", actor=self.member, expected_tools=["respond_to_user"],
        )
        internal = build_agent_context_bundle(trip=self.trip, actor=self.member).context
        chat = {row["id"]: row["content"] for row in internal["recent_chat"]}
        self.assertEqual(chat[str(visible.pk)], "Visible")
        self.assertNotIn(str(hidden.pk), chat)
        self.assertFalse(chat.get(str(deleted.pk)))
        self.assertEqual(context["recent_chat"], [
            {"sender_display_name": self.captain.display_name, "content": "Visible"},
            {"content": ""},
        ])
        for marker in ("Hidden marker", "Deleted marker", str(visible.pk), str(hidden.pk), str(deleted.pk)):
            self.assertFalse(marker in str(context))

    def test_busy_trip_visible_facts_and_version_scope(self):
        activities = busy_timeline(self.trip)
        bills = expense_history(self.trip, self.captain)
        versions = {}
        build = runner.build_agent_context_bundle

        def observe(**kwargs):
            bundle = build(**kwargs)
            versions.update(bundle.target_versions)
            return bundle

        with patch.object(runner, "build_agent_context_bundle", side_effect=observe):
            context = self.replay(
                "What is scheduled on day 2?", expected_tools=["respond_to_user"],
            )
        visits = [
            item for section in context["timeline"]["sections"] for item in section["activities"]
        ]
        rows = context["expenses"]["expenses"]
        self.assertEqual(len(visits), 120)
        self.assertEqual(len(rows), 80)
        self.assert_summary(context, "84240")
        self.assertEqual(rows[0]["id"], str(bills[-1].pk))
        for kind, included, source in (
            ("timeline_activity", visits, activities), ("expense", rows, bills),
        ):
            facts = {str(obj.pk): obj for obj in source}
            self.assertCountEqual(versions[kind], [row["id"] for row in included])
            for row in included:
                obj = facts[row["id"]]
                self.assertEqual(row["title"], obj.title)
                self.assertEqual(versions[kind][row["id"]]["updated_at"], obj.updated_at.isoformat())

        print(
            "E5 availability (diagnostic only)",
            f"day_2_visible={str(activities[-1].pk) in versions['timeline_activity']}",
            f"oldest_bill_visible={str(bills[0].pk) in versions['expense']}",
        )


class Controls(ScenarioCase):
    def test_wrong_action_fails_advice_check(self):
        with self.assertRaisesRegex(AssertionError, "unexpected tool sequence"):
            # Deliberately score a legitimate action against the advice-only contract.
            self.replay('Create expense "Lunch" 50000 VND.', expected_tools=["respond_to_user"])
        self.draft("expense.create")

    def test_fabricated_total_fails_fact_check(self):
        context = self.replay("Tổng chi phí là bao nhiêu?", expected_tools=["respond_to_user"])
        self.assert_summary(context, "0")
        context["expenses"]["summary"]["total_amount"] = "1"
        with self.assertRaisesRegex(AssertionError, "incorrect trip total"):
            self.assert_summary(context, "0")
