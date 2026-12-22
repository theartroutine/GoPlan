"""Drafts in chat payloads share one read per viewer without sharing permissions."""

from datetime import timedelta
from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APITestCase

from ai.models import AIActionDraft, AIInteraction
from chat.models import ChatMessage, ChatMessageHiddenForUser
from chat.services import (
    build_chat_message_ws_payload,
    build_visible_chat_event_for_viewer,
    list_chat_messages,
)
from expenses.models import SettlementTransfer, TripSettlement
from test_helpers import auth_headers, create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, TripMember, TripRole
from trips.services import TripNotFoundError, transfer_captaincy

KINDS = ("expense", "status", "transfer", "day", "member")


class ActionDraftReadTests(APITestCase):
    def setUp(self):
        self.captain, self.requester, self.assignee, self.payer, self.recipient = [
            create_completed_user(f"{name}@example.test", name, f"ADR{i}00", display_name=name)
            for i, name in enumerate(["captain", "requester", "assignee", "payer", "recipient"])
        ]
        self.trip = create_trip_with_captain(self.captain)
        for user in (self.requester, self.assignee, self.payer, self.recipient):
            self.join(user)
        self.section = self.trip.timeline_sections.create(section_date="2026-06-01", label="Day 1")
        self.settlement = TripSettlement.objects.create(trip=self.trip, status="FINALIZED")
        prompt = ChatMessage.objects.create(trip=self.trip, sender=self.requester, content="@GoPlanAI help")
        self.interaction = AIInteraction.objects.create(
            trip=self.trip, requested_by=self.requester, prompt_message=prompt, prompt="help",
            status="SUCCEEDED", lock_expires_at=timezone.now(),
        )

    def join(self, user):
        return TripMember.objects.create(
            trip=self.trip, user=user, role=TripRole.MEMBER, status=MemberStatus.ACTIVE,
        )

    def message(self, *kinds):
        message = ChatMessage.objects.create(trip=self.trip, sender_kind="AI", content="Review these.")
        return message, [self.draft(message, kind) for kind in kinds]

    def draft(self, message, kind, **changes):
        """Each draft gets its own target, so a shared read cannot hide a wrong lookup."""
        fields = {"status": "READY"}
        if kind == "expense":
            fields.update(action_type="expense.create", payload={"title": "Dinner"})
        elif kind == "status":
            activity = self.section.activities.create(
                trip=self.trip, title="Museum", time_mode="FLEXIBLE",
                assignee_scope="USER", assignee_user=self.assignee,
            )
            fields.update(
                action_type="timeline.activity.status.update",
                payload={"activity_id": str(activity.id), "status": "IN_PROGRESS"},
            )
        elif kind == "transfer":
            transfer = SettlementTransfer.objects.create(
                settlement=self.settlement, payer=self.payer, recipient=self.recipient, amount=Decimal("10"),
            )
            fields.update(
                action_type="settlement.transfer.mark_sent", payload={"transfer_id": str(transfer.id)},
            )
        else:
            name = {"day": "section_id", "member": "user_id"}[kind]
            fields.update(
                action_type="expense.contribution.set", status="NEEDS_INFO", missing_fields=[{"name": name}],
            )
        return AIActionDraft.objects.create(**{
            "trip": self.trip, "interaction": self.interaction, "response_message": message,
            "requested_by": self.requester, "expires_at": timezone.now() + timedelta(hours=1),
            **fields, **changes,
        })

    def flags(self, viewer):
        """Return {draft id: (can_confirm, can_cancel, can_edit)} over HTTP, and check the socket agrees."""
        response = self.client.get(f"/api/trips/{self.trip.id}/chat/messages", **auth_headers(viewer))
        self.assertEqual(response.status_code, 200)
        history = {row["id"]: row for row in response.json()["results"] if row["action_drafts"]}
        for message in ChatMessage.objects.filter(pk__in=history):
            event = build_visible_chat_event_for_viewer(build_chat_message_ws_payload(message), viewer)
            self.assertCountEqual(event["message"]["action_drafts"], history[str(message.pk)]["action_drafts"])
        return {
            draft["id"]: (draft["can_confirm"], draft["can_cancel"], draft["can_edit"])
            for row in history.values() for draft in row["action_drafts"]
        }

    def assert_same_count(self, call, add_more):
        with CaptureQueriesContext(connection) as before:
            call()
        add_more()
        with CaptureQueriesContext(connection) as after:
            call()
        self.assertEqual(len(after), len(before), [query["sql"] for query in after])

    def test_history_queries_do_not_grow_with_drafts(self):
        self.message(*KINDS)
        self.assert_same_count(
            lambda: list_chat_messages(user=self.captain, trip_id=self.trip.id),
            lambda: [self.message(*KINDS) for _ in range(3)],
        )

    def test_push_queries_do_not_grow_with_drafts(self):
        message, _ = self.message(*KINDS)
        event = build_chat_message_ws_payload(message)
        self.assert_same_count(
            lambda: build_visible_chat_event_for_viewer(event, self.assignee),
            lambda: [self.draft(message, kind) for kind in KINDS * 3],
        )

    def test_publishing_without_a_viewer_skips_permission_reads(self):
        message, _ = self.message("expense", "status", "transfer")
        # The drafts and the reactions. No viewer means no permission to look up.
        with self.assertNumQueries(2):
            build_chat_message_ws_payload(message)

    def test_each_viewer_gets_only_their_own_permissions(self):
        _, (expense, status, transfer, day, _member) = self.message(*KINDS)
        other, (their_status, their_transfer) = self.message("status", "transfer")
        self.section.activities.filter(pk=their_status.payload["activity_id"]).update(assignee_user=self.payer)
        SettlementTransfer.objects.filter(pk=their_transfer.payload["transfer_id"]).update(
            payer=self.recipient, recipient=self.payer,
        )
        expired = self.draft(other, "expense", expires_at=timezone.now() - timedelta(seconds=1))
        broken = self.draft(other, "status", payload={"activity_id": "not-a-uuid", "status": "DONE"})
        drafts = (expense, status, transfer, day, their_status, their_transfer, expired, broken)
        none, confirm = (False, False, False), (True, True, False)
        cancel, edit = (False, True, False), (False, True, True)
        expected = {
            self.captain: (confirm, confirm, none, edit, confirm, none, none, none),
            self.requester: (cancel, cancel, cancel, edit, cancel, cancel, none, cancel),
            self.assignee: (none, confirm, none, none, none, none, none, none),
            self.payer: (none, none, confirm, none, confirm, none, none, none),
            self.recipient: (none, none, none, none, none, confirm, none, none),
        }
        for viewer, rows in expected.items():
            with self.subTest(viewer=viewer.display_name):
                flags = self.flags(viewer)
                self.assertEqual(tuple(flags[str(draft.id)] for draft in drafts), rows)

    def test_the_next_read_follows_role_and_membership_changes(self):
        message, (expense, status) = self.message("expense", "status")
        event = build_chat_message_ws_payload(message)
        keys = str(expense.id), str(status.id)

        def confirmable(viewer):
            flags = self.flags(viewer)
            return [flags[key][0] for key in keys]

        self.assertEqual(confirmable(self.captain), [True, True])
        self.assertEqual(confirmable(self.assignee), [False, True])

        self.trip.refresh_from_db()
        members = self.trip.memberships
        transfer_captaincy(
            self.trip.id, self.captain, trip_updated_at=self.trip.updated_at,
            captain_membership_id=members.get(user=self.captain).pk,
            target_membership_id=members.get(user=self.assignee).pk,
        )
        self.assertEqual(confirmable(self.captain), [False, False])
        self.assertEqual(confirmable(self.assignee), [True, True])

        TripMember.objects.filter(user=self.captain).update(status=MemberStatus.REMOVED)
        with self.assertRaises(TripNotFoundError):
            build_visible_chat_event_for_viewer(event, self.captain)
        response = self.client.get(f"/api/trips/{self.trip.id}/chat/messages", **auth_headers(self.captain))
        self.assertEqual(response.status_code, 404)

        # A rejoined former captain has two rows. Only the active member row counts.
        self.join(self.captain)
        self.assertEqual(confirmable(self.captain), [False, False])

        ChatMessageHiddenForUser.objects.create(message=message, user=self.captain)
        self.assertEqual(self.flags(self.captain), {})
        self.assertIsNone(build_visible_chat_event_for_viewer(event, self.captain))
