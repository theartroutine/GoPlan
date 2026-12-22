from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch

from django.test import TestCase, override_settings

from ai.agent.display import build_display
from ai.agent.runner import run_goplan_ai_agent
from ai.agent.tools import resolve_tool
from ai.deepseek import (
    DeepSeekProviderError,
    DeepSeekToolResult,
    DeepSeekUsage,
    ToolCallParsed,
)
from ai.lifecycle import InteractionAlreadyRunningError, claim_interaction_for_run
from ai.models import AIInteractionErrorCode as Code
from ai.realtime import push_ai_typing_started
from ai.services import enqueue_ai_interaction
from ai.tasks import run_goplan_ai_interaction
from ai.tests.test_tasks import _make_interaction


def response(*calls):
    return DeepSeekToolResult("private-response", list(calls), DeepSeekUsage(7, 2, 9), "stop")


class UsageTelemetryTests(TestCase):
    def setUp(self):
        self.interaction = _make_interaction()
        self.interaction.refresh_from_db()
        self.interaction.prompt = "private-prompt"

    def assert_safe(self, logs):
        for record in logs.records:
            self.assertIsNone(record.exc_info)
            self.assertNotIn("private-", str(vars(record)))
            self.assertNotIn(str(self.interaction.pk), str(vars(record)))
            self.assertFalse(
                {"trip_id", "user_id", "draft_id", "errors", "reason"} & vars(record).keys()
            )

    @patch("ai.agent.runner.complete_with_tools")
    def test_retry_replaces_snapshot_even_when_provider_fails(self, complete):
        complete.side_effect = [
            DeepSeekProviderError(Code.PROVIDER_BAD_RESPONSE, usage=DeepSeekUsage(7, 2, 9)),
            DeepSeekProviderError(Code.TIMEOUT),
            response(),
        ]
        task_id = str(self.interaction.pk)
        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(task_id)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.total_tokens, 9)
        with patch("ai.agent.runner.time") as clock, self.assertRaises(DeepSeekProviderError):
            clock.monotonic.side_effect = [1, 1.125]
            run_goplan_ai_interaction(task_id)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.status, "PENDING")
        self.assertEqual(self.interaction.error_code, Code.TIMEOUT)
        self.assertEqual(self.interaction.latency_ms, 125)
        self.assertIsNone(self.interaction.total_tokens)
        self.assertEqual(self.interaction.tool_calls_count, 0)
        with patch("django.utils.timezone.now", return_value=self.interaction.lock_expires_at):
            run_goplan_ai_interaction(task_id)
            run_goplan_ai_interaction(task_id)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.status, "SUCCEEDED")
        self.assertEqual(self.interaction.attempt_count, 3)
        self.assertEqual(self.interaction.total_tokens, 9)
        self.assertEqual(complete.call_count, 3)

    @override_settings(DEEPSEEK_API_KEY="synthetic")
    @patch("ai.deepseek.OpenAI")
    def test_rejected_response_keeps_reported_usage(self, client):
        client.return_value.chat.completions.create.return_value = SimpleNamespace(
            choices=[], usage=SimpleNamespace(prompt_tokens=4, completion_tokens=0, total_tokens=4)
        )
        result = run_goplan_ai_agent(interaction=self.interaction)
        self.assertEqual(result.error_code, Code.PROVIDER_BAD_RESPONSE)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.total_tokens, 4)
        self.assertEqual(self.interaction.output_tokens, 0)
        self.assertIsNotNone(self.interaction.latency_ms)

    @patch("ai.agent.runner.complete_with_tools")
    def test_provider_timer_stops_before_local_repair(self, complete):
        with patch("ai.agent.runner.time") as clock:
            clock.monotonic.return_value = 1

            def provider(**kwargs):
                clock.monotonic.return_value = 1.25
                return response()

            def repair(**kwargs):
                clock.monotonic.return_value = 3
                return kwargs["provider_result"]

            complete.side_effect = provider
            with patch("ai.agent.runner._maybe_repair_provider_result", side_effect=repair):
                run_goplan_ai_agent(interaction=self.interaction)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.latency_ms, 250)

    @override_settings(DEEPSEEK_API_KEY="")
    def test_preflight_and_context_failures_have_no_provider_sample(self):
        with self.assertLogs("ai.agent.runner") as logs:
            result = run_goplan_ai_agent(interaction=self.interaction)
            self.assertEqual(result.error_code, Code.CONFIG_MISSING)
            with patch(
                "ai.agent.runner.build_agent_context_bundle",
                side_effect=ValueError("private-context"),
            ):
                result = run_goplan_ai_agent(interaction=self.interaction)
            self.assertEqual(result.error_code, Code.INTERNAL_ERROR)
        self.interaction.refresh_from_db()
        self.assertIsNone(self.interaction.latency_ms)
        self.assert_safe(logs)

    @patch("ai.agent.runner.complete_with_tools")
    def test_tool_rejections_and_handler_failures_are_redacted(self, complete):
        with self.assertLogs("ai.agent.runner") as logs:
            for name, code in [
                ("private-tool", Code.TOOL_UNKNOWN),
                ("update_action_draft", Code.TOOL_VALIDATION_FAILED),
            ]:
                complete.return_value = response(
                    ToolCallParsed("private-id", name, '{"fields":{"title":"private-arg"}}')
                )
                self.assertEqual(run_goplan_ai_agent(interaction=self.interaction).error_code, code)
            complete.return_value = response()
            handler = Mock(side_effect=ValueError("private-handler"))
            tool = replace(resolve_tool("respond_to_user"), handler=handler)
            with patch("ai.agent.runner.resolve_tool", return_value=tool):
                self.assertEqual(
                    run_goplan_ai_agent(interaction=self.interaction).error_code,
                    Code.INTERNAL_ERROR,
                )
            handler.assert_called_once()
        self.assert_safe(logs)

    @patch("ai.agent.runner.complete_with_tools")
    def test_local_itinerary_reply_has_no_provider_sample_or_identifiers(self, complete):
        self.interaction.prompt = "Apply optimization for day 3"
        with self.assertLogs("ai.agent.runner") as logs:
            result = run_goplan_ai_agent(interaction=self.interaction)
        self.assertTrue(result.message_text)
        complete.assert_not_called()
        self.interaction.refresh_from_db()
        self.assertIsNone(self.interaction.latency_ms)
        self.assertIsNone(self.interaction.total_tokens)
        self.assert_safe(logs)

    def test_unknown_display_action_is_redacted(self):
        with self.assertLogs("ai.agent.display", "WARNING") as logs:
            build_display(action_type="private-action", payload={}, trip_context={})
        self.assert_safe(logs)

    @patch("ai.agent.runner.complete_with_tools", side_effect=RuntimeError("private-sdk"))
    def test_unexpected_provider_error_preserves_task_failure(self, complete):
        with self.assertLogs("ai.tasks", "ERROR") as logs:
            run_goplan_ai_interaction(str(self.interaction.pk))
        self.assert_safe(logs)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.error_code, Code.TASK_ERROR)
        self.assertIsNotNone(self.interaction.latency_ms)
        self.assertIsNone(self.interaction.input_tokens)

    def test_lock_retry_reason_has_no_interaction_id(self):
        claim_interaction_for_run(self.interaction.pk)
        with self.assertRaises(InteractionAlreadyRunningError) as retry:
            claim_interaction_for_run(self.interaction.pk)
        self.assertFalse(retry.exception.args)

    def test_worker_errors_have_no_exception_details(self):
        with self.assertLogs("ai", "ERROR") as logs:
            with patch(
                "ai.realtime.get_channel_layer", side_effect=RuntimeError("private-channel")
            ):
                push_ai_typing_started(self.interaction)
            with patch(
                "ai.tasks.run_goplan_ai_interaction.delay",
                side_effect=RuntimeError("private-queue"),
            ):
                self.assertFalse(enqueue_ai_interaction(self.interaction))
            with patch("ai.tasks.run_goplan_ai_agent", side_effect=RuntimeError("private-task")):
                run_goplan_ai_interaction(str(self.interaction.pk))
        self.assertEqual(len(logs.records), 3)
        self.assert_safe(logs)
