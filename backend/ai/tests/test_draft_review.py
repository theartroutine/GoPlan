from datetime import time

from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from ai.agent.display import build_display
from ai.agent.draft_mutations import patch_action_draft
from ai.agent.draft_presentation import build_action_draft_presentation
from ai.agent.drafts import create_action_draft
from ai.models import AIActionDraftStatus, AIInteraction
from chat.models import ChatMessage
from expenses.models import Expense
from test_helpers import create_completed_user
from trips.services import create_trip


class DraftReviewTests(SimpleTestCase):
    def test_review_uses_saved_target_values_without_exposing_identifiers(self):
        for action, payload, target, expected in (
            ("expense.update", {"total_amount": "31.25"}, {"total_amount": "26.5"},
             {"Previous amount": "26.5 USD"}),
            ("expense.update", {"description": ""}, {}, {"Description": "Cleared"}),
            ("expense.contribution.set", {"scope": "all_participants_paid"}, {"title": "Tickets"},
             {"Expense": "Tickets"}),
            ("timeline.activity.status.update", {"status": "DONE"}, {"status": "UPCOMING"},
             {"Previous status": "Upcoming", "Status": "Done"}),
        ):
            with self.subTest(action=action):
                display = build_display(
                    action_type=action, payload=payload,
                    trip_context={"currency_code": "USD"},
                    target={**target, "id": "private-id"},
                )
                rows = {row["label"]: row["value"] for row in display["meta"]}
                self.assertEqual({key: rows.get(key) for key in expected}, expected)
                self.assertNotIn("private-id", str(display))

    def test_explicit_payments_take_priority_over_all_paid_scope(self):
        display = build_display(
            action_type="expense.contribution.set",
            payload={
                "scope": "all_participants_paid",
                "contributions": [{"user_id": "private-id", "amount": "10"}],
            },
            trip_context={"currency_code": "USD"},
        )
        self.assertEqual(display["title"], "Update expense contributions")
        self.assertNotIn("private-id", str(display))


class SavedDraftReviewTests(TestCase):
    def test_activity_time_change_shows_both_clocks_in_trip_time(self):
        actor = create_completed_user("clock@example.test", "clock", "CLK001")
        trip = create_trip(
            captain=actor, name="Clocks", destination="Hue",
            start_date="2026-08-01", end_date="2026-08-01",
        )
        trip.refresh_from_db()
        activity = trip.timeline_sections.first().activities.create(
            trip=trip, title="Walk", system_type="SIGHTSEEING",
            time_mode="TIME_RANGE", start_time=time(8), end_time=time(9),
        )
        _, display = build_action_draft_presentation(
            action_type="timeline.activity.update", trip=trip,
            payload={"activity_id": str(activity.id), "data": {"end_time": "10:00:00"}},
        )
        rows = {row["label"]: row["value"] for row in display["meta"]}
        self.assertEqual(rows["Previous time"], "08:00 – 09:00")
        self.assertEqual(rows["Time"], "08:00 – 10:00")


    def test_partial_save_updates_review_before_final_confirmation(self):
        actor = create_completed_user("review@example.test", "review", "REV001")
        trip = create_trip(
            captain=actor, name="Review", destination="Hue",
            start_date="2026-08-01", end_date="2026-08-01",
        )
        interaction = AIInteraction.objects.create(
            trip=trip, requested_by=actor, lock_expires_at=timezone.now(),
            prompt_message=ChatMessage.objects.create(trip=trip, sender=actor, content="Review"),
        )
        draft = create_action_draft(
            trip=trip, interaction=interaction, action_type="expense.create", payload={},
        )
        updated = patch_action_draft(
            draft_id=draft.pk, trip_id=trip.pk, actor=actor, patch_payload={"title": "Museum"},
        )
        self.assertEqual(updated.status, AIActionDraftStatus.NEEDS_INFO)
        self.assertEqual(updated.display["title"], "Museum")
        self.assertEqual([field["name"] for field in updated.missing_fields], ["total_amount"])
        self.assertFalse(Expense.objects.filter(trip=trip).exists())
