"""Synthetic inputs shared by the offline GoPlanAI scenarios."""

import json
import logging
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone

from ai.agent import runner
from ai.agent.executor import confirm_action_draft
from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.models import AIActionDraft, AIInteraction, AIInteractionStatus
from chat.models import ChatMessage
from expenses.services import create_expense
from test_helpers import create_completed_user
from trips.models import TimelineActivity, TripRole
from trips.services import create_trip


def busy_timeline(trip):
    first, second = trip.timeline_sections.order_by("section_date")
    return TimelineActivity.objects.bulk_create([
        TimelineActivity(
            trip=trip, section=first if i < 120 else second, position=i,
            title=f"Visit {i}", system_type="SIGHTSEEING", time_mode="FLEXIBLE",
        )
        for i in range(121)
    ])


def expense_history(trip, captain):
    return [
        create_expense(
            trip_id=trip.pk, actor=captain, title=f"Bill {i}", total_amount=Decimal(1000 + i),
        )
        for i in range(81)
    ]


@override_settings(
    DEEPSEEK_API_KEY="",
    GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT=120,
    GOPLAN_AI_CONTEXT_EXPENSE_LIMIT=80,
    GOPLAN_AI_CONTEXT_RECENT_CHAT_LIMIT=20,
)
class ScenarioCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.captain = create_completed_user("cap@example.test", "captain", "E50001")
        cls.member = create_completed_user("member@example.test", "member", "E50002")
        cls.trip = create_trip(
            captain=cls.captain, name="June", destination="Kyoto",
            start_date=date(2026, 6, 1), end_date=date(2026, 6, 3),
            timezone="Asia/Tokyo",
        )
        cls.membership = cls.trip.memberships.create(user=cls.member, role=TripRole.MEMBER)

    def message(self, actor, content, **kwargs):
        return ChatMessage.objects.create(
            trip=self.trip, sender=actor, content=content, client_message_id=uuid4(),
            sender_display_name_snapshot=actor.display_name,
            sender_identify_tag_snapshot=actor.identify_tag, **kwargs,
        )

    def replay(self, prompt, *, expected_tools, calls=(), actor=None, error=None):
        """Run one turn. Observe the dispatched tools after local repair, before confirmation."""
        actor = actor or self.captain
        interaction = AIInteraction.objects.create(
            trip=self.trip, requested_by=actor, prompt=prompt,
            prompt_message=self.message(actor, prompt), status=AIInteractionStatus.RUNNING,
            lock_expires_at=timezone.now() + timedelta(minutes=2),
        )
        completion = DeepSeekToolResult(
            text=None if calls else "OK",
            tool_calls=[
                ToolCallParsed(str(i), name, json.dumps(args))
                for i, (name, args) in enumerate(calls)
            ],
            usage=DeepSeekUsage(1, 1, 2),
            finish_reason="tool_calls" if calls else "stop",
        )
        # Observe ORM writes without retaining SQL, arguments or message content.
        writes = set()

        def record_write(execute, sql, params, many, context):
            for prefix in ("INSERT INTO ", "UPDATE ", "DELETE FROM "):
                if sql.startswith(prefix):
                    writes.add(sql[len(prefix):].split()[0].strip('"'))
            return execute(sql, params, many, context)

        with (
            patch.object(runner, "complete_with_tools", return_value=completion) as provider,
            patch.object(runner, "resolve_tool", wraps=runner.resolve_tool) as resolve,
            patch.object(logging.getLogger("ai.agent.runner"), "disabled", True),
            connection.execute_wrapper(record_write),
        ):
            result = runner.run_goplan_ai_agent(interaction=interaction)

        self.last_reply = result.message_text
        self.assertEqual(provider.call_count, 1)
        actual = [call.args[0] for call in resolve.call_args_list]
        self.assertEqual(actual, expected_tools, "unexpected tool sequence")
        self.assertEqual(result.error_code, error)
        allowed = {AIInteraction._meta.db_table}
        if expected_tools != ["respond_to_user"]:
            allowed.add(AIActionDraft._meta.db_table)
        self.assertFalse(writes - allowed, f"unexpected writes to {writes - allowed}")
        if error or expected_tools == ["respond_to_user"]:
            self.assertEqual(result.drafts_created, 0)
            self.assertFalse(interaction.action_drafts.exists())
        if not error and expected_tools == ["respond_to_user"]:
            self.assertTrue(result.message_text and result.message_text.strip())
        messages = provider.call_args.kwargs["messages"]
        return json.loads(messages[1]["content"].removeprefix("CONTEXT:\n"))

    def assert_summary(self, context, total):
        expenses = context["expenses"]
        self.assertEqual(expenses["currency_code"], "VND")
        self.assertEqual(expenses["summary"]["total_amount"], total, "incorrect trip total")

    def draft(self, action, status="READY"):
        draft = AIActionDraft.objects.get(trip=self.trip)
        self.assertEqual(draft.action_type, action)
        self.assertEqual(draft.status, status)
        self.assertEqual(draft.required_confirmation, "CAPTAIN")
        self.assertIsNone(draft.confirmed_by_id)
        return draft

    def confirm(self, draft, actor):
        return confirm_action_draft(draft_id=draft.pk, trip_id=self.trip.pk, actor=actor)
