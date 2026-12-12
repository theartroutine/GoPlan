import json
from datetime import date, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone

from ai.agent.context import build_agent_context_bundle
from ai.agent.runner import run_goplan_ai_agent
from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.models import AIActionDraft, AIInteraction, AIInteractionStatus
from ai.tasks import run_goplan_ai_interaction
from chat.models import ChatMessage, ChatMessageHiddenForUser
from expenses.models import Expense
from test_helpers import create_completed_user
from trips.models import TimelineActivity
from trips.services import create_trip


class ContextCoverageTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.actor = create_completed_user("coverage@example.test", "coverage", "COV001")
        cls.trip = create_trip(
            captain=cls.actor, name="Coverage", destination="Hue",
            start_date=date(2026, 7, 1), end_date=date(2026, 7, 3),
        )
        cls.trip.timeline_sections.create(section_date=cls.trip.end_date, label="Day 3")
        cls.days = list(cls.trip.timeline_sections.order_by("section_date"))

    def activities(self, day, count):
        return TimelineActivity.objects.bulk_create([
            TimelineActivity(
                trip=self.trip, section=self.days[day - 1], title=f"Visit {day}-{i}",
                time_mode="FLEXIBLE", system_type="SIGHTSEEING", position=i,
            )
            for i in range(count)
        ])

    def expenses(self, count):
        return Expense.objects.bulk_create([
            Expense(
                trip=self.trip, title=f"Fare {i}", currency_code="VND", total_amount=1000,
                collector=self.actor, created_by=self.actor,
            )
            for i in range(count)
        ])

    def message(self, content, **kwargs):
        return ChatMessage.objects.create(
            trip=self.trip, sender=self.actor, content=content, client_message_id=uuid4(),
            sender_display_name_snapshot=self.actor.display_name,
            sender_identify_tag_snapshot=self.actor.identify_tag, **kwargs,
        )

    def bundle(self):
        return build_agent_context_bundle(trip=self.trip, actor=self.actor)

    def test_cap_then_omitted_day_is_distinct_from_empty_day_and_partial_day(self):
        first = self.activities(1, 120)
        exact = self.bundle()
        late = self.activities(2, 1)[0]
        bundle = self.bundle()
        sections = bundle.context["timeline"]["sections"]
        self.assertEqual([len(s["activities"]) for s in sections], [120, 0, 0])
        self.assertEqual(bundle.context["sections"], exact.context["sections"])
        self.assertEqual(set(bundle.target_versions["timeline_activity"]), {str(a.id) for a in first})
        self.assertNotIn(str(late.id), json.dumps(bundle.context, default=str))
        self.assertEqual(bundle.context["coverage"]["timeline"], {
            "included": 120, "total": 121,
            "incomplete_sections": {str(self.days[1].id): {"included": 0, "total": 1}},
        })
        self.assertEqual(exact.context["coverage"]["timeline"], {
            "included": 120, "total": 120, "incomplete_sections": {},
        })
        self.activities(1, 1)
        incomplete = self.bundle().context["coverage"]["timeline"]["incomplete_sections"]
        self.assertEqual(incomplete[str(self.days[0].id)], {"included": 120, "total": 121})
        self.assertNotIn(str(self.days[2].id), incomplete)

    def test_expense_totals_survive_row_limit_and_only_included_ids_have_versions(self):
        self.expenses(80)
        exact = self.bundle()
        self.expenses(1)
        bundle = self.bundle()
        self.assertEqual(bundle.context["expenses"]["summary"]["total_amount"], "81000")
        rows = bundle.context["expenses"]["expenses"]
        self.assertEqual(len(rows), 80)
        self.assertEqual(set(bundle.target_versions["expense"]), {row["id"] for row in rows})
        self.assertEqual(exact.context["coverage"]["expenses"], {
            "included": 80, "total": 80, "summary_scope": "trip",
        })
        self.assertEqual(bundle.context["coverage"]["expenses"], {
            "included": 80, "total": 81, "summary_scope": "trip",
        })

    def test_chat_window_is_scoped_before_checking_for_older_messages(self):
        for i in range(19):
            self.message(f"Note {i}")
        self.message("deleted marker", deleted_for_everyone_at=timezone.now())
        hidden = self.message("hidden marker")
        ChatMessageHiddenForUser.objects.create(user=self.actor, message=hidden)
        exact = self.bundle().context
        self.message("Latest")
        context = self.bundle().context
        self.assertEqual(len(context["recent_chat"]), 20)
        self.assertEqual(context["recent_chat"][0]["content"], "Note 1")
        self.assertEqual(context["recent_chat"][-2]["content"], "")
        self.assertNotIn("marker", json.dumps(context, default=str))
        self.assertNotIn(str(hidden.id), json.dumps(context, default=str))
        self.assertFalse(exact["coverage"]["recent_chat"]["has_older"])
        self.assertTrue(context["coverage"]["recent_chat"]["has_older"])

    def interaction(self, prompt):
        return AIInteraction.objects.create(
            trip=self.trip, requested_by=self.actor, prompt_message=self.message(prompt),
            prompt=prompt, status=AIInteractionStatus.PENDING,
            lock_expires_at=timezone.now() + timedelta(minutes=2),
        )

    @patch("ai.agent.runner.complete_with_tools")
    def test_provider_payload_and_chat_do_not_mistake_omitted_activity_for_empty(self, complete):
        self.activities(1, 120)
        self.activities(2, 1)
        interaction = self.interaction("Ngày 2 có hoạt động gì?")
        complete.return_value = response(None, ("respond_to_user", {"message": "Ngày 2 trống."}))
        # Exercise an omitted day independently of prompt-based prioritization.
        with patch("ai.agent.runner.build_agent_context_bundle", return_value=self.bundle()):
            run_goplan_ai_interaction.apply(args=[str(interaction.id)], throw=True)
        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.SUCCEEDED)
        self.assertIn("1 hoạt động", interaction.response_message.content)
        self.assertNotIn("trống", interaction.response_message.content)
        complete.assert_called_once()
        system, data, user = complete.call_args.kwargs["messages"]
        self.assertIn("incomplete_sections", system["content"])
        self.assertIn("expenses.summary", system["content"])
        self.assertIn("Never invent IDs", system["content"])
        context = json.loads(data["content"].removeprefix("CONTEXT:\n"))
        self.assertEqual(context["coverage"]["timeline"]["total"], 121)
        self.assertEqual(user["content"], interaction.prompt)

    @patch("ai.agent.runner.complete_with_tools")
    def test_provider_receives_global_summary_and_only_visible_recent_chat(self, complete):
        self.expenses(81)
        for i in range(20):
            self.message(f"Note {i}")
        hidden = self.message("hidden marker")
        ChatMessageHiddenForUser.objects.create(user=self.actor, message=hidden)
        self.message("deleted marker", deleted_for_everyone_at=timezone.now())
        complete.return_value = response("No previous messages.")
        result = run_goplan_ai_agent(interaction=self.interaction("What was the first message?"))
        self.assertIn("latest 20 messages", result.message_text)
        complete.assert_called_once()
        data = complete.call_args.kwargs["messages"][1]["content"]
        self.assertNotIn("marker", data)
        self.assertNotIn(str(hidden.id), data)
        context = json.loads(data.removeprefix("CONTEXT:\n"))
        self.assertEqual(context["expenses"]["summary"]["total_amount"], "81000")
        self.assertEqual(context["coverage"]["expenses"]["total"], 81)
        self.assertEqual(len(context["expenses"]["expenses"]), 80)

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=1)
    @patch("ai.agent.runner.complete_with_tools")
    def test_partial_answers_do_not_warn_on_complete_data_or_repair_conditional_requests(self, complete):
        self.activities(1, 2)
        self.expenses(2)
        for prompt, reply, expected in [
            ("Is day 1 empty?", "Yes.", "1/2 activities"),
            ("List all expenses", "Only one.", "1/2 expenses"),
            ("Show the latest expense", "Fare 1", "Fare 1"),
            ('Add an activity "Lunch" in the first free slot on day 1', "OK", "1/2 activities"),
            ("Ngày 3 có hoạt động gì?", "Ngày 3 trống.", "Ngày 3 trống."),
            ("What is the total for all expenses?", "2000 VND", "2000 VND"),
            ("Who is the captain?", "Alex", "Alex"),
            ("If day 1 is free, add an activity.", "Day 1 is free.", "1/2 activities"),
            ("Tạo khoản chi nếu chưa có.", "Chưa có.", "1/2 khoản chi"),
        ]:
            with self.subTest(prompt=prompt):
                if "first free slot" in prompt:
                    complete.return_value = response(None, ("respond_to_user", {"message": reply}))
                else:
                    complete.return_value = response(reply)
                result = run_goplan_ai_agent(interaction=self.interaction(prompt))
                self.assertIsNone(result.error_code)
                if expected == reply:
                    self.assertEqual(result.message_text, expected)
                else:
                    self.assertIn(expected, result.message_text)
                    self.assertNotIn(reply, result.message_text)
        self.assertFalse(AIActionDraft.objects.exists())

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=1, GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=1)
    @patch("ai.agent.runner.complete_with_tools")
    def test_unseen_targets_rollback_the_turn_but_included_edits_keep_one_card(self, complete):
        visible, omitted = self.activities(1, 2)
        self.expenses(2)
        oldest = Expense.objects.order_by("created_at").first()
        edit = ("update_timeline_activity", {"activity_id": str(visible.id), "title": "Walk"})
        for action, field, target in [
            ("delete_timeline_activity", "activity_id", omitted),
            ("delete_expense", "expense_id", oldest),
        ]:
            with self.subTest(action=action):
                complete.return_value = response(None, edit, (action, {field: str(target.id)}))
                result = run_goplan_ai_agent(interaction=self.interaction("Edit and delete"))
                self.assertIsNone(result.error_code)
                self.assertIn("can’t verify", result.message_text)
                self.assertNotIn(str(target.id), result.message_text)
                self.assertEqual(result.drafts_created, 0)
                self.assertFalse(AIActionDraft.objects.exists())
        complete.return_value = response(None, edit, ("respond_to_user", {"message": "Please review."}))
        result = run_goplan_ai_agent(interaction=self.interaction("Edit the day 1 activity"))
        self.assertEqual(result.message_text, "Please review.")
        self.assertEqual(result.drafts_created, 1)
        self.assertEqual(AIActionDraft.objects.get().preconditions["target"]["id"], str(visible.id))
        visible.refresh_from_db()
        self.assertEqual(visible.title, "Visit 1-0")

    @patch("ai.agent.runner.complete_with_tools")
    def test_partial_day_can_only_target_its_own_visible_activity(self, complete):
        other = self.activities(1, 1)[0]
        visible = self.activities(2, 3)[0]
        for limit, target, expected in [(1, other, 0), (2, other, 0), (2, visible, 1)]:
            with self.settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=limit):
                bundle = self.bundle()
            with patch("ai.agent.runner.build_agent_context_bundle", return_value=bundle):
                complete.return_value = response(None, ("delete_timeline_activity", {"activity_id": str(target.id)}))
                result = run_goplan_ai_agent(interaction=self.interaction("Delete the day 2 activity"))
                self.assertEqual(result.drafts_created, expected)
        self.assertEqual(AIActionDraft.objects.get().preconditions["target"]["id"], str(visible.id))

    @override_settings(GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=1)
    @patch("ai.agent.runner.complete_with_tools")
    def test_finalization_still_checks_the_whole_dashboard(self, complete):
        self.expenses(2)
        complete.return_value = response(None, ("finalize_settlement", {}))
        result = run_goplan_ai_agent(interaction=self.interaction("Finalize settlement if all expenses are paid"))
        self.assertIn("2000", result.message_text)
        self.assertFalse(AIActionDraft.objects.exists())


def response(text, *calls):
    return DeepSeekToolResult(
        text=text,
        tool_calls=[ToolCallParsed(str(i), name, json.dumps(args)) for i, (name, args) in enumerate(calls)],
        usage=DeepSeekUsage(1, 1, 2),
        finish_reason="tool_calls" if calls else "stop",
    )
