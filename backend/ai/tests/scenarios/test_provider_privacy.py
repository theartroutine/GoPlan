"""Exercise the real SDK serializer with an in-memory HTTP response."""

import json
from datetime import datetime, timedelta
from decimal import Decimal
from unittest.mock import patch

import httpx
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from ai.agent import runner
from ai.models import AIActionDraft, AIInteraction
from chat.models import ChatMessageHiddenForUser
from expenses.models import SettlementTransfer, TripSettlement
from expenses.services import create_expense
from trips.services import create_timeline_activity

from .fixtures import ScenarioCase


@override_settings(DEEPSEEK_API_KEY="offline", DEEPSEEK_BASE_URL="https://provider.invalid")
class ProviderPrivacy(ScenarioCase):
    def setUp(self):
        self.send = self.enterContext(patch.object(httpx.Client, "send", autospec=True))
        self.send.side_effect = lambda client, request, **kwargs: httpx.Response(
            200, request=request, json={
                "id": "offline", "model": "offline", "object": "chat.completion", "created": 1,
                "choices": [{"index": 0, "finish_reason": "stop",
                             "message": {"role": "assistant", "content": "OK"}}],
            },
        )
        day = self.trip.timeline_sections.first()
        self.private = {
            "contact_phone": "+15550100987", "contact_name": "PrivateContact",
            "booking_reference": "PrivateBooking", "note": "PrivateNote",
            "meeting_point": "PrivateMeeting", "external_link": "https://example.test/PrivateLink",
            "location_note": "PrivateLocationNote", "location_label": "PrivateLabel",
        }
        self.visit = create_timeline_activity(self.trip.pk, day.pk, actor=self.captain, data={
            "title": "Train", "system_type": "TRANSPORTATION", "time_mode": "TIME_RANGE",
            "start_time": "09:00", "end_time": "10:00",
            "assignee_scope": "USER", "assignee_user_id": self.member.pk,
            **self.private, "location_mode": "STRUCTURED",
            "place": {"provider": "HERE", "provider_id": "PrivateProvider", "title": "PrivatePlace",
                      "address": "PrivateAddress", "lat": "35.123456", "lng": "135.654321"},
        })
        self.bill = create_expense(
            trip_id=self.trip.pk, actor=self.captain, title="Tickets",
            total_amount=Decimal("12345"), description="PrivateDescription",
        )
        previous = self.turn("PrivatePriorPrompt")
        self.pending = AIActionDraft.objects.create(
            trip=self.trip, interaction=previous, requested_by=self.captain,
            action_type="expense.create", status="NEEDS_INFO", required_confirmation="CAPTAIN",
            summary="PrivateSummary", payload={"description": "PrivateDraft"},
            missing_fields=[{"name": "total_amount", "label": "PrivateFieldLabel"}],
            expires_at=timezone.now() + timedelta(hours=1),
        )

    def turn(self, prompt, actor=None):
        actor = actor or self.captain
        return AIInteraction.objects.create(
            trip=self.trip, requested_by=actor, prompt=prompt,
            prompt_message=self.message(actor, "@GoPlanAI " + prompt),
            lock_expires_at=timezone.now() + timedelta(minutes=2),
        )

    def request_context(self, prompt, actor=None):
        interaction = self.turn(prompt, actor)
        with self.assertLogs("ai.agent.runner") as logs:
            result = runner.run_goplan_ai_agent(interaction=interaction)
        self.assertIsNone(result.error_code)
        self.assertEqual(self.send.call_count, 1)
        body = self.send.call_args.args[1].content.decode()
        markers = {
            **self.private, "provider": "PrivateProvider", "place": "PrivatePlace",
            "address": "PrivateAddress", "latitude": "35.123456", "longitude": "135.654321",
            "description": "PrivateDescription", "summary": "PrivateSummary",
            "draft": "PrivateDraft", "field": "PrivateFieldLabel", "prior_prompt": "PrivatePriorPrompt",
            "member_tag": self.member.identify_tag, "captain_tag": self.captain.identify_tag,
            "trip_id": str(self.trip.pk), "prompt_id": str(interaction.prompt_message_id),
        }
        self.assertEqual([key for key, value in markers.items() if value in body], [])
        self.assertFalse(any("Private" in str(vars(record)) for record in logs.records))
        system, data, user = json.loads(body)["messages"]
        self.assertEqual(user, {"role": "user", "content": prompt})
        self.assertFalse(prompt in data["content"])
        self.assertIn("incomplete_sections", system["content"])
        self.assertFalse("Private" in body)
        return json.loads(data["content"].removeprefix("CONTEXT:\n"))

    def test_cost_question_keeps_money_and_tool_references(self):
        self.message(self.member, "PrivateUnrelatedChat")
        settlement = TripSettlement.objects.create(trip=self.trip, status="FINALIZED")
        transfer = SettlementTransfer.objects.create(
            settlement=settlement, payer=self.member, recipient=self.captain, amount=Decimal("6172"),
        )
        context = self.request_context("How much did the trip cost?")
        self.assert_summary(context, "12345")
        self.assertEqual(context["recent_chat"], [])
        expenses = context["expenses"]
        self.assertEqual(expenses["expenses"][0]["id"], str(self.bill.pk))
        self.assertNotIn("updated_at", expenses["expenses"][0])
        self.assertEqual(expenses["settlement"]["id"], str(settlement.pk))
        row, = expenses["settlement"]["transfers"]
        self.assertEqual((row["id"], row["amount"]), (str(transfer.pk), "6172"))
        self.assertEqual(row["payer"]["id"], str(self.member.pk))
        draft, = context["active_drafts"]
        self.assertEqual(draft["draft_id"], str(self.pending.pk))
        self.assertEqual(draft["missing_field_labels"], ["Amount"])
        self.assertNotIn("target_versions", context)

    def test_schedule_with_member_permissions_and_full_authorized_timeline(self):
        self.message(self.member, "PrivateUnrelatedChat")
        client = APIClient()
        client.force_authenticate(self.member)
        url = f"/api/trips/{self.trip.pk}/timeline"
        before = client.get(url).data
        row = before["sections"][0]["activities"][0]
        for key, value in self.private.items():
            self.assertEqual((row["location"] if key.startswith("location_") else row)[key], value)
        self.assertTrue(row["location"]["open_url"])
        context = self.request_context("What is scheduled on day 1?", self.member)
        section = context["timeline"]["sections"][0]
        visit, = section["activities"]
        self.assertEqual(visit["id"], str(self.visit.pk))
        self.assertEqual((visit["title"], visit["start_time"]), ("Train", "09:00:00"))
        self.assertFalse(visit["capabilities"]["can_edit"])
        self.assertEqual(visit["assignee"]["id"], str(self.member.pk))
        self.assertNotIn("location", visit)
        self.assertEqual(context["sections"][0]["section_id"], section["id"])
        self.assertEqual(client.get(url).data, before)

    def test_explicit_chat_request_only_includes_visible_group_text(self):
        self.message(self.captain, "Meet at noon")
        hidden = self.message(self.captain, "PrivateHidden")
        ChatMessageHiddenForUser.objects.create(message=hidden, user=self.member)
        self.message(self.captain, "PrivateDeleted", deleted_for_everyone_at=timezone.now())
        self.message(self.captain, "PrivateResponse", sender_kind="AI")
        self.message(self.captain, "https://example.test/PrivateQR.png")
        self.message(self.captain, "Call +1 555 010 0987 PrivatePhone")
        self.message(self.captain, "Booking reference PrivateTicket")
        context = self.request_context("Summarize recent chat messages. CurrentPrompt", self.member)
        self.assertEqual([m["content"] for m in context["recent_chat"] if m["content"]], ["Meet at noon"])
        self.assertTrue(all("id" not in m for m in context["recent_chat"]))

    def test_obvious_links_in_labels_are_withheld_but_explicit_prompt_is_unchanged(self):
        self.trip.expenses.update(title="https://example.test/PrivateReceipt")
        self.trip.timeline_activities.update(title="Call +1 555 010 0987 PrivateTitle")
        context = self.request_context("What is on day 1? See https://example.test/ExplicitPrompt")
        self.assertFalse(context["expenses"]["expenses"][0]["title"])
        self.assertFalse(context["timeline"]["sections"][0]["activities"][0]["title"])

    def test_incidental_chat_word_does_not_attach_history(self):
        self.message(self.member, "PrivateUnrelatedChat")
        for prompt in (
            'How much did the "Chat" expense cost?', "What is the message limit?",
            "Show me the Chat expense.", "Có tin gì mới về thời tiết?",
        ):
            with self.subTest(prompt=prompt):
                self.send.reset_mock()
                context = self.request_context(prompt)
                self.assertEqual(context["recent_chat"], [])

    def test_hidden_draft_response_and_unknown_ui_fields_are_not_forwarded(self):
        response = self.message(self.captain, "PrivateReply", sender_kind="AI")
        self.pending.response_message = response
        self.pending.save(update_fields=["response_message"])
        ChatMessageHiddenForUser.objects.create(message=response, user=self.member)
        build = runner.build_agent_context_bundle

        def with_extra_fields(**kwargs):
            bundle = build(**kwargs)
            row = bundle.context["timeline"]["sections"][0]["activities"][0]
            row["qr_file"] = "PrivateQRFile"
            row["assignee"]["avatar"] = "PrivateAvatar"
            bundle.context["expenses"]["summary"]["attachment"] = "PrivateFile"
            bundle.target_versions["expense"][str(self.bill.pk)]["internal"] = "PrivateVersion"
            return bundle

        with patch.object(runner, "build_agent_context_bundle", side_effect=with_extra_fields):
            context = self.request_context("Which drafts need input?", self.member)
        self.assertEqual(context["active_drafts"], [])

    def test_no_request_after_removal_or_prompt_withdrawal(self):
        for reason in ("hidden", "deleted", "removed"):
            with self.subTest(reason=reason):
                self.send.reset_mock()
                interaction = self.turn("Show the schedule", self.member)
                if reason == "hidden":
                    ChatMessageHiddenForUser.objects.create(message=interaction.prompt_message, user=self.member)
                elif reason == "deleted":
                    self.trip.chat_messages.filter(pk=interaction.prompt_message_id).update(
                        deleted_for_everyone_at=timezone.now(),
                    )
                else:
                    self.trip.memberships.filter(user=self.member).update(status="REMOVED")
                result = runner.run_goplan_ai_agent(interaction=interaction)
                self.assertIsNotNone(result.error_code)
                self.send.assert_not_called()

    def test_local_optimization_protects_booking_without_disclosing_details(self):
        create_timeline_activity(self.trip.pk, self.visit.section_id, actor=self.captain, data={
            "title": "Walk", "system_type": "SIGHTSEEING", "time_mode": "TIME_RANGE",
            "start_time": "09:45", "end_time": "10:45",
        })
        instant = datetime.fromisoformat("2026-06-01T07:00:00+09:00")
        with patch("django.utils.timezone.now", return_value=instant):
            result = runner.run_goplan_ai_agent(interaction=self.turn("Optimize day 1"))
        self.send.assert_not_called()
        self.assertIn("Walk", result.message_text)
        self.assertIn("10:15", result.message_text)
        self.assertFalse(any(value in result.message_text for value in self.private.values()))
        self.assertEqual(result.drafts_created, 0)
