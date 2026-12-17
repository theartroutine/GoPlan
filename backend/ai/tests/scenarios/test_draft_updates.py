"""update_action_draft business errors end the turn with a reply, not a retry."""

import json
from datetime import timedelta
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from ai.agent import runner
from ai.agent.context import build_agent_context_bundle
from ai.models import AIActionDraft, AIInteraction
from chat.models import ChatMessageHiddenForUser
from trips.models import TimelineActivity, TripStatus

from .fixtures import ScenarioCase


class DraftUpdates(ScenarioCase):
    def pending(self, actor, title="Lunch"):
        self.replay(f'Create expense "{title}".', expected_tools=["create_expense"], actor=actor)
        draft = AIActionDraft.objects.filter(requested_by=actor).latest("created_at")
        self.assertEqual(draft.status, "NEEDS_INFO")
        self.assertEqual([f["name"] for f in draft.missing_fields], ["total_amount"])
        return draft

    def status_draft(self, assignee):
        activity = TimelineActivity.objects.create(
            trip=self.trip, section=self.trip.timeline_sections.first(), position=0,
            title="Museum", system_type="SIGHTSEEING", time_mode="FLEXIBLE",
            assignee_scope="USER", assignee_user=assignee,
        )
        interaction = AIInteraction.objects.create(
            trip=self.trip, requested_by=self.captain, prompt="Mark it",
            prompt_message=self.message(self.captain, "Mark it"),
            lock_expires_at=timezone.now() + timedelta(minutes=2),
        )
        return AIActionDraft.objects.create(
            trip=self.trip, interaction=interaction, requested_by=self.captain,
            action_type="timeline.activity.status.update", status="NEEDS_INFO",
            required_confirmation="TIMELINE_ACTIVITY_STATUS",
            payload={"activity_id": str(activity.pk)},
            missing_fields=[{"name": "status", "label": "Status"}],
            expires_at=timezone.now() + timedelta(hours=1),
        )

    def listed(self, actor):
        context = self.replay("Any open drafts?", expected_tools=["respond_to_user"], actor=actor)
        return {row["draft_id"] for row in context["active_drafts"]}

    def assert_rejected(self, prompt, calls, *, actor, expected_tools=None):
        def snapshot():
            return sorted(
                (str(pk), status, json.dumps(payload, sort_keys=True))
                for pk, status, payload in AIActionDraft.objects.values_list("pk", "status", "payload")
            )

        before = snapshot()
        self.replay(
            prompt, actor=actor, calls=calls,
            expected_tools=expected_tools or [name for name, _ in calls],
        )
        # The whole batch rolls back and the turn still succeeds with a reply.
        self.assertEqual(snapshot(), before)
        self.assertTrue(self.last_reply and self.last_reply.strip())
        return self.last_reply

    def test_context_lists_only_drafts_the_actor_may_edit(self):
        own = self.pending(self.member)
        captains = self.pending(self.captain, "Dinner")
        assigned = self.status_draft(self.member)
        not_assigned = self.status_draft(self.captain)
        self.assertEqual(self.listed(self.member), {str(own.pk), str(assigned.pk)})
        # The active captain may legitimately fill a member's captain-managed draft.
        self.assertEqual(
            self.listed(self.captain),
            {str(own.pk), str(captains.pk), str(assigned.pk), str(not_assigned.pk)},
        )

    def test_owner_and_captain_checks_do_not_query_per_draft(self):
        self.pending(self.member)

        def count():
            with CaptureQueriesContext(connection) as queries:
                build_agent_context_bundle(trip=self.trip, actor=self.captain)
            return len(queries)

        baseline = count()
        for title in ("A", "B", "C"):
            self.pending(self.member, title)
            self.pending(self.captain, title + "2")
        self.assertEqual(count(), baseline)

    def test_draft_outside_context_rolls_back_the_turn(self):
        # The actor's own draft would pass the handler. Hiding its prompt keeps it
        # out of context, so only the context check can refuse the update.
        draft = self.pending(self.member)
        ChatMessageHiddenForUser.objects.create(message=draft.interaction.prompt_message, user=self.member)
        self.assertNotIn(str(draft.pk), self.listed(self.member))
        reply = self.assert_rejected(
            "Add taxi and set that draft to 5000.",
            [
                ("create_expense", {"title": "Taxi", "total_amount": "1000"}),
                ("update_action_draft", {"draft_id": str(draft.pk), "fields": {"total_amount": "5000"}}),
            ],
            actor=self.member,
        )
        self.assertNotIn(str(draft.pk), reply)
        self.assertNotIn("Lunch", reply)

    def test_draft_closed_after_context_is_reported_without_retry(self):
        build = runner.build_agent_context_bundle
        for change in ("expired", "cancelled", "completed trip"):
            with self.subTest(change=change):
                draft = self.pending(self.captain)
                row, = (
                    row for row in build_agent_context_bundle(trip=self.trip, actor=self.captain)
                    .context["active_drafts"] if row["draft_id"] == str(draft.pk)
                )
                # Close the draft before the turn, then replay the context read
                # that still offered it, as if the change landed in between.
                if change == "expired":
                    AIActionDraft.objects.filter(pk=draft.pk).update(
                        expires_at=timezone.now() - timedelta(seconds=1),
                    )
                elif change == "cancelled":
                    AIActionDraft.objects.filter(pk=draft.pk).update(status="CANCELLED")
                else:
                    type(self.trip).objects.filter(pk=self.trip.pk).update(status=TripStatus.COMPLETED)

                def stale_build(**kwargs):
                    bundle = build(**kwargs)
                    if row not in bundle.context["active_drafts"]:
                        bundle.context["active_drafts"].append(row)
                    return bundle

                with patch.object(runner, "build_agent_context_bundle", side_effect=stale_build):
                    reply = self.assert_rejected(
                        "75.000 đồng.",
                        [("update_action_draft", {"draft_id": str(draft.pk), "fields": {"total_amount": "75000"}})],
                        actor=self.captain,
                    )
                # Chat is closed on a read-only trip, so do not ask for a new request.
                self.assertIn("chỉ đọc" if change == "completed trip" else "gửi lại", reply)
                type(self.trip).objects.filter(pk=self.trip.pk).update(status=TripStatus.PLANNING)
                AIActionDraft.objects.filter(pk=draft.pk).update(status="CANCELLED")

    def test_invalid_or_unrequested_fields_get_a_label_based_reply(self):
        draft = self.pending(self.captain)
        for fields in ({"total_amount": "PrivateValue"}, {"collector_id": str(self.member.pk)}):
            with self.subTest(fields=list(fields)):
                reply = self.assert_rejected(
                    "Add taxi and update the lunch draft.",
                    [
                        ("create_expense", {"title": "Taxi", "total_amount": "1000"}),
                        ("update_action_draft", {"draft_id": str(draft.pk), "fields": fields}),
                    ],
                    actor=self.captain,
                )
                self.assertIn("Amount", reply)
                self.assertNotIn("PrivateValue", reply)
                self.assertNotIn(str(self.member.pk), reply)
