from datetime import date, time, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone

from ai.agent.executor import (
    AIActionDraftForbiddenError,
    AIActionDraftStaleError,
    confirm_action_draft,
)
from ai.agent.runner import run_goplan_ai_agent
from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.models import AIActionDraft, AIInteraction
from chat.models import ChatMessage
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripMember
from trips.services import create_trip


class ItineraryAdviceTests(TestCase):
    def setUp(self):
        self.actor = create_completed_user("route@example.test", "route", "ROU001")
        self.trip = create_trip(
            captain=self.actor, name="Harbor", destination="Da Nang",
            start_date=date(2035, 6, 1), end_date=date(2035, 6, 3),
            timezone="Asia/Ho_Chi_Minh",
        )
        self.day = self.trip.timeline_sections.create(section_date=self.trip.end_date, label="Day 3")
        self.provider = self.enterContext(patch("ai.agent.runner.complete_with_tools"))
        self.provider.return_value = DeepSeekToolResult(
            text=None,
            tool_calls=[ToolCallParsed("reply", "respond_to_user", '{"message":"Hello"}')],
            usage=DeepSeekUsage(10, 5, 15), finish_reason="tool_calls",
        )

    def ask(self, prompt):
        message = ChatMessage.objects.create(
            trip=self.trip, sender=self.actor, client_message_id=uuid4(),
            content=f"@GoPlanAI {prompt}",
        )
        interaction = AIInteraction.objects.create(
            trip=self.trip, requested_by=self.actor, prompt_message=message,
            prompt=prompt, lock_expires_at=timezone.now() + timedelta(minutes=2),
        )
        return run_goplan_ai_agent(interaction=interaction)

    def stop(self, title, start=None, end=None, **kwargs):
        mode = "TIME_RANGE" if end else "AT_TIME" if start else "FLEXIBLE"
        return TimelineActivity.objects.create(
            trip=self.trip, section=self.day, title=title, system_type="SIGHTSEEING",
            time_mode=kwargs.pop("time_mode", mode), start_time=start, end_time=end, **kwargs,
        )

    def conflict(self):
        self.train = self.stop("Train", time(9), time(10), booking_reference="reserved")
        self.walk = self.stop("Walk", time(9, 45), time(10, 45))

    def test_advice_first_even_when_earlier_days_fill_the_budget(self):
        self.conflict()
        first = self.trip.timeline_sections.first()
        TimelineActivity.objects.bulk_create([
            TimelineActivity(trip=self.trip, section=first,
                             title="Other", time_mode="FLEXIBLE") for _ in range(121)
        ])
        result = self.ask("Tối ưu lịch ngày 3 để bớt đi vòng và tránh trùng giờ")
        self.assertIn("trùng", result.message_text)
        self.assertIn("Walk", result.message_text)
        self.assertIn("09:45", result.message_text)
        self.assertIn("10:15", result.message_text)
        self.assertNotIn("reserved", result.message_text)
        self.assertNotIn("Other", result.message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.provider.assert_not_called()

    def draft(self):
        self.conflict()
        result = self.ask("Apply optimization for day 3")
        self.assertEqual(result.drafts_created, 1, result.message_text)
        self.provider.assert_not_called()
        return AIActionDraft.objects.get()

    def confirm(self, draft, actor=None):
        return confirm_action_draft(draft_id=draft.id, trip_id=self.trip.id, actor=actor or self.actor)

    def test_one_time_only_draft_requires_current_captain(self):
        draft = self.draft()
        self.assertEqual(draft.required_confirmation, "CAPTAIN")
        self.assertEqual(draft.payload, {
            "activity_id": str(self.walk.id),
            "data": {"start_time": "10:15:00", "end_time": "11:15:00"},
        })
        self.walk.refresh_from_db()
        self.assertEqual(self.walk.start_time, time(9, 45))
        new_lead = create_completed_user("lead@example.test", "lead", "ROU002")
        self.trip.memberships.update(role="MEMBER")
        TripMember.objects.create(trip=self.trip, user=new_lead, role="CAPTAIN")
        with self.assertRaises(AIActionDraftForbiddenError):
            self.confirm(draft)
        self.confirm(draft, new_lead)
        self.walk.refresh_from_db()
        self.train.refresh_from_db()
        self.assertEqual(self.walk.start_time, time(10, 15))
        self.assertEqual(self.walk.end_time, time(11, 15))
        self.assertEqual(self.train.end_time, time(10))

    def test_changed_target_fails_confirmation(self):
        draft = self.draft()
        self.walk.note = "Keep this time"
        self.walk.save()
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(draft)

    def test_new_neighbor_invalidates_unchanged_target(self):
        draft = self.draft()
        self.stop("Lunch", time(11), time(12))
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(draft)
        self.walk.refresh_from_db()
        self.assertEqual(self.walk.start_time, time(9, 45))

    def test_no_data_or_draft_after_removal(self):
        self.conflict()
        self.trip.memberships.update(status="REMOVED")
        result = self.ask("Áp dụng tối ưu ngày 3")
        self.assertIsNone(result.message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.provider.assert_not_called()

    @override_settings(GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=2)
    def test_truncated_day_does_not_suggest_a_partial_fix(self):
        self.conflict()
        self.stop("Late arrival", time(11))
        self.assertIn("complete day", self.ask("Apply day 3 optimization").message_text)
        self.assertFalse(AIActionDraft.objects.exists())

    def test_midnight_and_timezone(self):
        self.conflict()
        with patch("django.utils.timezone.now", return_value=timezone.datetime.fromisoformat(
                "2035-06-01T18:00:00+00:00")):
            prompt = "Can you make tomorrow’s plan less rushed?"
            self.assertIn("10:15", self.ask(prompt).message_text)
            self.trip.timezone = "America/Los_Angeles"
            self.trip.save()
            message = self.ask(prompt).message_text
            self.assertIn("2035-06-02", message)
            self.assertNotIn("Walk", message)
        self.provider.assert_not_called()

    def test_part_of_day_is_not_consent_to_reschedule_the_whole_day(self):
        self.conflict()
        with patch("django.utils.timezone.now", return_value=timezone.datetime.fromisoformat(
                "2035-06-02T08:00:00+07:00")):
            self.assertIn("Walk", self.ask("Tối ưu lịch cho mai").message_text)
            self.assertIn("?", self.ask("Áp dụng tối ưu sáng mai").message_text)
        with patch("django.utils.timezone.now", return_value=timezone.datetime.fromisoformat(
                "2035-06-03T08:00:00+07:00")):
            self.assertIn("?", self.ask("Apply optimization for tonight").message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.provider.assert_not_called()

    def test_calendar_date_gives_advice_before_explicit_apply(self):
        self.conflict()
        result = self.ask("Tối ưu lịch ngày 3/6")
        self.assertIn("2035-06-03", result.message_text)
        self.assertIn("Walk", result.message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.ask("Áp dụng tối ưu ngày 3 tháng 6")
        draft = AIActionDraft.objects.get()
        self.assertEqual(draft.payload["activity_id"], str(self.walk.id))
        self.walk.refresh_from_db()
        self.assertEqual(self.walk.start_time, time(9, 45))
        self.provider.assert_not_called()

    def test_unclear_requests_never_guess_constraints_or_consent(self):
        self.conflict()
        for prompt in ("Optimize the itinerary", "Optimize day 0", "Optimize day 4",
                       "Optimize day 1 and day 3", "Tối ưu lịch 3/6",
                       "Áp dụng tối ưu ngày 3/7", "Áp dụng tối ưu ngày 3/6 hoặc ngày thứ 2",
                       "Optimize day 3 but keep Walk fixed", "Apply optimization for day 3 after 19:00",
                       "Do not apply optimization for day 3", "Optimize day 3 with a 45 min buffer"):
            with self.subTest(prompt=prompt):
                self.assertIn("?", self.ask(prompt).message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.provider.assert_not_called()

    def test_multiple_conflicts_or_midnight_overflow_need_clarification(self):
        self.stop("Train", time(22), time(23), booking_reference="reserved")
        self.stop("Late stop", time(22, 50), time(23, 50))
        self.assertIn("one move", self.ask("Apply day 3 optimization").message_text)
        self.stop("Last stop", time(23, 45), time(23, 55))
        self.assertIn("one move", self.ask("Apply day 3 optimization").message_text)
        self.assertFalse(AIActionDraft.objects.exists())

    def test_preserve_fixed_unknown_and_inactive_stops(self):
        self.stop("Done", time(9), time(10), status="DONE")
        self.stop("Cancelled", time(9), time(10), status="CANCELLED")
        self.stop("Festival", time_mode="ALL_DAY")
        self.stop("Optional")
        self.stop("Lunch", time(12), time(13), note="Keep fixed")
        self.stop("Train", time(12, 30))
        message = self.ask("Apply optimization for 2035-06-03").message_text
        self.assertIn("Lunch / Train", message)
        self.assertFalse(AIActionDraft.objects.exists())

    def test_no_change_or_unknown_duration(self):
        self.stop("One", time(8), time(9))
        self.stop("Two", time(10), time(11))
        self.assertIn("already", self.ask("Optimize day 3").message_text)
        self.stop("Three", time(11, 45))
        self.assertIn("start-only", self.ask("Optimize day 3").message_text)
        self.assertFalse(AIActionDraft.objects.exists())

    def place(self, name, lng, *hours):
        return self.stop(name, *hours, location_mode="STRUCTURED", place_provider="HERE",
                         place_provider_id=name, place_lat=0, place_lng=lng)

    def test_explain_short_gap_without_inventing_travel_time(self):
        self.place("A", 0, time(9), time(10))
        self.place("B", 0.1, time(10, 5), time(11))
        message = self.ask("Optimize day 3").message_text
        self.assertIn("5 min", message)
        self.assertIn("~11.1 km straight-line", message)
        self.assertIn("10:15-11:10", message)

    def test_flexible_order_is_advisory_and_stable(self):
        self.place("A", 0)
        self.place("C", 0.2)
        self.place("B", 0.1)
        message = self.ask("Apply optimization for day 3").message_text
        self.assertIn("A → C → B (~33.4 km)", message)
        self.assertIn("A → B → C (~22.2 km)", message)
        self.assertIn("straight-line", message)
        self.assertFalse(AIActionDraft.objects.exists())
        self.assertEqual(list(self.day.activities.values_list("title", flat=True)), ["A", "C", "B"])

    def test_missing_places_and_ties_do_not_cause_churn(self):
        self.place("A", 0)
        self.place("B", 0)
        last = self.place("C", None)
        self.assertIn("coordinates", self.ask("Optimize day 3").message_text)
        last.place_lng = 0
        last.save()
        self.assertIn("No single swap", self.ask("Optimize day 3").message_text)

    def test_general_chat_keeps_provider_path(self):
        self.assertEqual(self.ask("What is on day 3?").message_text, "Hello")
        self.provider.assert_called_once()

    def test_ambiguous_follow_up_cannot_replay_previous_advice(self):
        from ai.lifecycle import finish_interaction_success

        self.conflict()
        first = self.ask("Optimize day 3")
        finish_interaction_success(interaction=AIInteraction.objects.get(), message_text=first.message_text)
        second = self.ask("Apply it")
        self.assertIn("Which upcoming", second.message_text)
        finish_interaction_success(
            interaction=AIInteraction.objects.get(response_message=None), message_text=second.message_text,
        )
        self.assertIn("ngày nào", self.ask("Áp dụng đi").message_text)
        self.provider.assert_not_called()
        self.assertFalse(AIActionDraft.objects.exists())

    def test_hidden_or_deleted_current_prompt_is_ignored(self):
        self.conflict()
        self.ask("Optimize day 3")
        interaction = AIInteraction.objects.get()
        interaction.prompt = "Apply day 3 optimization"
        message = interaction.prompt_message
        hidden = message.hidden_for_users.create(user=self.actor)
        self.assertIsNone(run_goplan_ai_agent(interaction=interaction).message_text)
        hidden.delete()
        message.deleted_for_everyone_at = timezone.now()
        message.save()
        self.assertIsNone(run_goplan_ai_agent(interaction=interaction).message_text)
        self.assertFalse(AIActionDraft.objects.exists())
        self.provider.assert_not_called()

    def test_nested_range_counts_only_actual_overlap(self):
        self.stop("Museum", time(8), time(11))
        self.stop("Ticket desk", time(9), time(9, 10))
        self.assertIn("overlap by 10 min", self.ask("Optimize day 3").message_text)

    def test_reject_modified_payload_and_started_activity(self):
        draft = self.draft()
        draft.payload["data"]["start_time"] = "09:55:00"
        draft.save()
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(draft)
        draft.payload["data"]["start_time"] = "10:15:00"
        draft.save()
        with patch("django.utils.timezone.now", return_value=timezone.datetime.fromisoformat(
                "2035-06-03T09:46:00+07:00")):
            draft.expires_at = timezone.now() + timedelta(hours=1)
            draft.save()
            with self.assertRaises(AIActionDraftStaleError):
                self.confirm(draft)

    def test_distant_places_require_travel_clarification_even_with_a_buffer(self):
        self.place("A", 0, time(9), time(10))
        self.place("B", 1, time(10, 30), time(11))
        message = self.ask("Apply day 3 optimization").message_text
        self.assertIn("~111.2 km straight-line in 30 min", message)
        self.assertIn("How will you travel?", message)
        self.assertFalse(AIActionDraft.objects.exists())

    def test_vietnamese_draft_and_new_constraints_at_confirmation(self):
        self.conflict()
        result = self.ask("Áp dụng tối ưu 2035-06-03")
        self.assertIn("Trưởng nhóm", result.message_text)
        draft = AIActionDraft.objects.get()
        self.train.end_time = time(10, 30)
        self.train.save()
        with self.assertRaises(AIActionDraftStaleError):
            self.confirm(draft)

    def test_clarification_offers_a_complete_actionable_example(self):
        message = self.ask("Optimize the itinerary").message_text
        self.assertIn("Optimize day 1", message)
        self.assertIn("2035-06-01", self.ask("Optimize day 1").message_text)
        self.assertIn("Tối ưu ngày 1", self.ask("Tối ưu lịch").message_text)
        self.provider.assert_not_called()

    def test_common_booking_times_in_titles_cannot_move(self):
        self.conflict()
        for title in ("Ăn sáng 9h45", "Café 9h", "Museum tour 10am", "Gallery 10 pm",
                      "Museum tour 10 a.m.", "Café 9h45p"):
            self.walk.title = title
            self.walk.save()
            with self.subTest(title=title):
                self.assertEqual(self.ask("Apply day 3 optimization").drafts_created, 0)
        self.assertFalse(AIActionDraft.objects.exists())

    def test_question_is_not_an_apply_command(self):
        self.conflict()
        self.assertEqual(self.ask("Apply optimization for day 3?!").drafts_created, 0)

    def test_repeated_apply_on_unrelated_chat_stays_in_general_chat(self):
        from ai.lifecycle import finish_interaction_success

        for prompt in ("Show the trip budget", "Apply it", "Apply it"):
            result = self.ask(prompt)
            self.assertEqual(result.message_text, "Hello")
            finish_interaction_success(
                interaction=AIInteraction.objects.get(response_message=None),
                message_text=result.message_text,
            )
        self.assertEqual(self.provider.call_count, 3)
