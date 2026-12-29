"""update_action_draft business errors end the turn with a reply, not a retry."""

import json
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.models import AnonymousUser
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from ai.agent import runner
from ai.agent.context import _active_drafts_payload, build_agent_context_bundle
from ai.agent.drafts import editable_action_draft_ids
from ai.models import AIActionDraft, AIInteraction
from chat.models import ChatMessageHiddenForUser
from expenses.models import SettlementTransfer, TripSettlement
from test_helpers import create_trip_with_captain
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
        self.status_draft(self.member)
        with self.assertNumQueries(1):
            self.assertEqual(len(self.active_ids(self.captain)), 2)

        def count():
            with CaptureQueriesContext(connection) as queries:
                build_agent_context_bundle(trip=self.trip, actor=self.captain)
            return len(queries)

        baseline = count()
        for title in ("A", "B", "C"):
            self.pending(self.member, title)
            self.pending(self.captain, title + "2")
        self.assertEqual(count(), baseline)

    def active_ids(self, actor):
        rows = _active_drafts_payload(trip=self.trip, actor=actor, is_captain=actor == self.captain)
        return [row["draft_id"] for row in rows]

    def test_status_reads_are_bounded_to_the_first_20_visible_drafts(self):
        self.status_draft(self.member)  # Outside the page, even if a newer draft is denied.
        assigned = [self.status_draft(self.member) for _ in range(19)]
        self.status_draft(self.captain)
        hidden = self.status_draft(self.member)
        ChatMessageHiddenForUser.objects.create(message=hidden.interaction.prompt_message, user=self.member)

        with self.assertNumQueries(3):
            self.assertEqual(self.active_ids(self.member), [str(d.pk) for d in reversed(assigned)])

        self.membership.status = "LEFT"
        self.membership.save(update_fields=["status"])
        self.assertEqual(self.active_ids(self.member), [])

    def test_edit_checks_isolate_roles_and_activity_targets_by_trip(self):
        assigned = self.status_draft(self.member)
        other = create_trip_with_captain(self.member)
        foreign_target = AIActionDraft(
            trip=other, requested_by=self.captain, action_type=assigned.action_type,
            payload=assigned.payload, expires_at=assigned.expires_at,
        )
        managed = AIActionDraft(
            trip=other, requested_by=self.captain, action_type="expense.create",
            expires_at=assigned.expires_at,
        )
        drafts = [assigned, foreign_target, managed]
        self.assertEqual(editable_action_draft_ids(drafts, viewer=self.member), {assigned.pk, managed.pk})
        with self.assertNumQueries(0):
            self.assertEqual(editable_action_draft_ids(drafts, viewer=AnonymousUser()), set())

    def test_mixed_drafts_follow_current_transfer_permissions_and_trip(self):
        status = self.status_draft(self.member)
        settlement = TripSettlement.objects.create(trip=self.trip, status="FINALIZED")
        other = TripSettlement.objects.create(trip=create_trip_with_captain(self.captain), status="FINALIZED")

        def transfer_draft(settlement, payer, recipient, action):
            transfer = SettlementTransfer.objects.create(
                settlement=settlement, payer=payer, recipient=recipient, amount=100,
            )
            return AIActionDraft.objects.create(
                trip=self.trip, interaction=status.interaction, requested_by=self.captain,
                action_type=action, payload={"transfer_id": str(transfer.pk)}, expires_at=status.expires_at,
            )

        sent = transfer_draft(settlement, self.member, self.captain, "settlement.transfer.mark_sent")
        received = transfer_draft(settlement, self.captain, self.member, "settlement.transfer.confirm_received")
        transfer_draft(other, self.member, self.captain, "settlement.transfer.mark_sent")
        with self.assertNumQueries(4):
            self.assertEqual(self.active_ids(self.member), [str(sent.pk), str(status.pk)])

        settlement.transfers.filter(payer=self.captain).update(payer_marked_sent_at=timezone.now())
        self.assertEqual(self.active_ids(self.member), [str(received.pk), str(sent.pk), str(status.pk)])
        settlement.status = "REOPENED"
        settlement.save(update_fields=["status"])
        self.assertEqual(self.active_ids(self.member), [str(status.pk)])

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
