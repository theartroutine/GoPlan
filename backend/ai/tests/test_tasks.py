from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from django.db import DatabaseError, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from ai import services as ai_services
from ai.agent.draft_mutations import (
    AIActionDraftPatchFieldNotAllowedError,
    AIActionDraftTargetNotFoundError,
)
from ai.agent.draft_validation import AIActionDraftFieldValidationError
from ai.agent.drafts import create_action_draft
from ai.agent.executor import (
    AIActionDraftExpiredError,
    AIActionDraftForbiddenError,
    AIActionDraftNotReadyError,
)
from ai.agent.runner import AgentRunResult
from ai.deepseek import DeepSeekProviderError, DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.lifecycle import InteractionAlreadyRunningError, claim_interaction_for_run
from ai.models import (
    AIActionDraft,
    AIActionDraftStatus,
    AIInteraction,
    AIInteractionErrorCode,
    AIInteractionStatus,
)
from ai.services import (
    enqueue_ai_interaction,
    message_for_error_code,
    recover_stale_ai_interactions,
)
from ai.tasks import _handle_failure, run_goplan_ai_interaction
from chat.models import ChatMessage
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole
from trips.services.errors import TripTerminalError


def _make_trip(user):
    trip = Trip.objects.create(
        created_by=user,
        name="AI Task Trip",
        destination="Da Nang",
        start_date="2026-06-01",
        end_date="2026-06-05",
    )
    TripMember.objects.create(
        trip=trip,
        user=user,
        role=TripRole.CAPTAIN,
        status=MemberStatus.ACTIVE,
    )
    return trip


def _make_interaction():
    user = create_completed_user("ai-task@example.com", "aitask", "AIT001")
    trip = _make_trip(user)
    prompt_message = ChatMessage.objects.create(
        trip=trip,
        sender=user,
        sender_display_name_snapshot=user.display_name,
        sender_identify_tag_snapshot=user.identify_tag,
        content="@GoPlanAI hello",
        client_message_id=uuid4(),
    )
    interaction = AIInteraction.objects.create(
        trip=trip,
        requested_by=user,
        prompt_message=prompt_message,
        prompt="hello",
        status=AIInteractionStatus.PENDING,
        lock_expires_at=timezone.now() + timedelta(minutes=2),
    )
    return interaction


def _make_active_sibling_interaction(interaction):
    user = interaction.requested_by
    prompt_message = ChatMessage.objects.create(
        trip=interaction.trip,
        sender=user,
        sender_display_name_snapshot=user.display_name,
        sender_identify_tag_snapshot=user.identify_tag,
        content="@GoPlanAI newer",
        client_message_id=uuid4(),
    )
    return AIInteraction.objects.create(
        trip=interaction.trip,
        requested_by=user,
        prompt_message=prompt_message,
        prompt="newer",
        status=AIInteractionStatus.PENDING,
        lock_expires_at=timezone.now() + timedelta(minutes=2),
    )


class GoPlanAITaskTests(TestCase):
    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_task_success_creates_ai_message_and_saves_usage(
        self,
        mock_complete,
        mock_typing_started,
        mock_typing_stopped,
    ):
        interaction = _make_interaction()
        mock_complete.return_value = AgentRunResult(
            drafts_created=0,
            message_text="AI answer",
        )

        run_goplan_ai_interaction(str(interaction.id))

        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.SUCCEEDED)
        self.assertEqual(interaction.attempt_count, 1)
        self.assertIsNotNone(interaction.last_attempted_at)
        self.assertIsNotNone(interaction.response_message_id)
        self.assertEqual(interaction.response_message.content, "AI answer")
        self.assertEqual(interaction.response_message.sender_kind, "AI")
        mock_typing_started.assert_called_once()
        mock_typing_stopped.assert_called_once()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_task_provider_bad_response_triggers_retry(
        self,
        mock_complete,
        mock_typing_started,
        mock_typing_stopped,
    ):
        """PROVIDER_BAD_RESPONSE now has a retry policy (1 retry), so calling
        directly raises rather than immediately writing a failure message.
        The final failure message is only written once all retries are exhausted
        by the Celery worker."""
        interaction = _make_interaction()
        mock_complete.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.PROVIDER_BAD_RESPONSE
        )

        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(str(interaction.id))

        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.PENDING)
        self.assertLessEqual(interaction.lock_expires_at, timezone.now())
        mock_typing_started.assert_called_once()
        mock_typing_stopped.assert_called_once()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_redelivered_task_does_not_create_duplicate_ai_message(
        self,
        mock_complete,
        mock_typing_started,
        mock_typing_stopped,
    ):
        interaction = _make_interaction()
        mock_complete.return_value = AgentRunResult(
            drafts_created=0,
            message_text="AI answer",
        )

        run_goplan_ai_interaction(str(interaction.id))
        run_goplan_ai_interaction(str(interaction.id))

        interaction.refresh_from_db()
        ai_messages = ChatMessage.objects.filter(sender_kind="AI")
        self.assertEqual(ai_messages.count(), 1)
        self.assertEqual(interaction.status, AIInteractionStatus.SUCCEEDED)
        mock_complete.assert_called_once()
        mock_typing_started.assert_called_once()
        mock_typing_stopped.assert_called_once()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_task_success_persists_action_draft(
        self,
        mock_agent,
        _typing_started,
        _typing_stopped,
    ):
        interaction = _make_interaction()

        def run_agent(*, interaction):
            create_action_draft(
                trip=interaction.trip,
                interaction=interaction,
                action_type="expense.create",
                required_confirmation="CAPTAIN",
                status=AIActionDraftStatus.READY,
                payload={"title": "Dinner", "total_amount": "1200000"},
            )
            return AgentRunResult(
                drafts_created=1,
                message_text="I prepared an expense draft.",
            )

        mock_agent.side_effect = run_agent

        run_goplan_ai_interaction(str(interaction.id))

        interaction.refresh_from_db()
        draft = AIActionDraft.objects.get()
        self.assertEqual(draft.response_message, interaction.response_message)
        self.assertEqual(draft.action_type, "expense.create")
        self.assertEqual(draft.status, AIActionDraftStatus.READY)

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_enqueue_ai_interaction_saves_task_id(self, mock_delay):
        interaction = _make_interaction()
        mock_delay.return_value = SimpleNamespace(id="celery-task-1")

        enqueued = enqueue_ai_interaction(interaction)

        interaction.refresh_from_db()
        self.assertTrue(enqueued)
        self.assertEqual(interaction.celery_task_id, "celery-task-1")

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_enqueue_ai_interaction_failure_keeps_pending_for_recovery(self, mock_delay):
        interaction = _make_interaction()
        mock_delay.side_effect = RuntimeError("broker unavailable")

        enqueued = enqueue_ai_interaction(interaction)

        interaction.refresh_from_db()
        self.assertFalse(enqueued)
        self.assertEqual(interaction.status, AIInteractionStatus.PENDING)
        self.assertEqual(interaction.celery_task_id, "")

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_recovery_requeues_stale_running_interaction(self, mock_delay):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING,
            attempt_count=1,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )
        mock_delay.return_value = SimpleNamespace(id="recovered-task")

        result = recover_stale_ai_interactions()

        interaction.refresh_from_db()
        self.assertEqual(result["recovered"], 1)
        self.assertEqual(interaction.status, AIInteractionStatus.PENDING)
        self.assertEqual(interaction.celery_task_id, "recovered-task")
        self.assertGreater(interaction.lock_expires_at, timezone.now())

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_recovery_skips_stale_interaction_when_trip_has_active_interaction(
        self,
        mock_delay,
    ):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING,
            attempt_count=1,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )
        _make_active_sibling_interaction(interaction)
        mock_delay.return_value = SimpleNamespace(id="should-not-recover")

        result = recover_stale_ai_interactions()

        interaction.refresh_from_db()
        self.assertEqual(result, {"recovered": 0, "failed": 0, "skipped": 1})
        self.assertEqual(interaction.status, AIInteractionStatus.RUNNING)
        self.assertLess(interaction.lock_expires_at, timezone.now())
        mock_delay.assert_not_called()

    def test_claim_retries_stale_interaction_when_trip_has_active_interaction(self):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING,
            attempt_count=1,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )
        _make_active_sibling_interaction(interaction)

        with self.assertRaises(InteractionAlreadyRunningError):
            claim_interaction_for_run(str(interaction.id))

        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.RUNNING)
        self.assertEqual(interaction.attempt_count, 1)
        self.assertLess(interaction.lock_expires_at, timezone.now())

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_recovery_fails_abandoned_interaction_once(self, mock_delay):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING,
            attempt_count=3,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )

        result = recover_stale_ai_interactions()

        interaction.refresh_from_db()
        self.assertEqual(result["failed"], 1)
        self.assertEqual(interaction.status, AIInteractionStatus.FAILED)
        self.assertEqual(interaction.error_code, AIInteractionErrorCode.TASK_ERROR)
        self.assertEqual(
            interaction.response_message.content,
            message_for_error_code(AIInteractionErrorCode.TASK_ERROR),
        )
        mock_delay.assert_not_called()


    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_recovery_fails_a_prompt_no_worker_claimed(self, mock_delay):
        mock_delay.return_value = SimpleNamespace(id="task")
        interaction = _make_interaction()
        past_lock = timezone.now() - timedelta(seconds=1)
        AIInteraction.objects.filter(pk=interaction.pk).update(
            lock_expires_at=past_lock, created_at=timezone.now() - timedelta(minutes=11),
        )

        result = recover_stale_ai_interactions()

        interaction.refresh_from_db()
        self.assertEqual(result["failed"], 1)
        self.assertEqual(interaction.status, AIInteractionStatus.FAILED)
        self.assertEqual(interaction.error_code, AIInteractionErrorCode.PROVIDER_UNAVAILABLE)
        mock_delay.assert_not_called()

        # A recent unclaimed prompt is still republished.
        young = _make_active_sibling_interaction(interaction)
        AIInteraction.objects.filter(pk=young.pk).update(
            status=AIInteractionStatus.PENDING, lock_expires_at=past_lock,
        )
        self.assertEqual(recover_stale_ai_interactions()["recovered"], 1)
        mock_delay.assert_called_once_with(str(young.id))

    def test_a_retry_drops_drafts_left_by_the_crashed_attempt(self):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING, attempt_count=1,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )
        orphan = create_action_draft(
            trip=interaction.trip, interaction=interaction, action_type="expense.create",
            payload={"title": "Dinner", "total_amount": "100000", "collector_id": str(interaction.requested_by_id)},
        )
        other = _make_active_sibling_interaction(interaction)
        AIInteraction.objects.filter(pk=other.pk).update(
            status=AIInteractionStatus.SUCCEEDED, lock_expires_at=timezone.now() - timedelta(seconds=1),
        )
        kept = create_action_draft(
            trip=other.trip, interaction=other, action_type="expense.create",
            payload={"title": "Lunch", "total_amount": "100000", "collector_id": str(other.requested_by_id)},
        )

        claimed = claim_interaction_for_run(str(interaction.id))

        self.assertEqual(claimed.attempt_count, 2)
        self.assertFalse(AIActionDraft.objects.filter(pk=orphan.pk).exists())
        self.assertTrue(AIActionDraft.objects.filter(pk=kept.pk).exists())

    def test_a_final_failure_drops_detached_drafts(self):
        interaction = _make_interaction()
        orphan = create_action_draft(
            trip=interaction.trip, interaction=interaction, action_type="expense.create",
            payload={"title": "Dinner", "total_amount": "100000", "collector_id": str(interaction.requested_by_id)},
        )
        AIInteraction.objects.filter(pk=interaction.pk).update(
            status=AIInteractionStatus.RUNNING, attempt_count=3,
            lock_expires_at=timezone.now() - timedelta(seconds=1),
        )

        self.assertEqual(recover_stale_ai_interactions()["failed"], 1)

        self.assertFalse(AIActionDraft.objects.filter(pk=orphan.pk).exists())


class TaskDispatchTests(TestCase):
    def setUp(self):
        self.interaction = _make_interaction()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_task_dispatches_to_runner(
        self,
        mock_agent,
        _typing_started,
        _typing_stopped,
    ):
        mock_agent.return_value = AgentRunResult(drafts_created=0, message_text="hi")

        run_goplan_ai_interaction(str(self.interaction.id))

        mock_agent.assert_called_once()


class DraftUpdateFailureTests(TestCase):
    """Expected update_action_draft errors finish once, unexpected ones keep retrying."""

    def setUp(self):
        self.interaction = _make_interaction()
        self.draft = AIActionDraft.objects.create(
            trip=self.interaction.trip, interaction=self.interaction,
            requested_by=self.interaction.requested_by, action_type="expense.create",
            status=AIActionDraftStatus.NEEDS_INFO, required_confirmation="CAPTAIN",
            payload={"title": "Lunch"}, missing_fields=[{"name": "total_amount", "label": "Amount"}],
            expires_at=timezone.now() + timedelta(hours=1),
        )

    def run_turn(self, **handler_patch):
        completion = DeepSeekToolResult(
            text=None,
            tool_calls=[ToolCallParsed("1", "update_action_draft", json.dumps(
                {"draft_id": str(self.draft.pk), "fields": {"total_amount": "5000"}},
            ))],
            usage=DeepSeekUsage(1, 1, 2),
            finish_reason="tool_calls",
        )
        with (
            patch("ai.tasks.push_ai_typing_started"),
            patch("ai.tasks.push_ai_typing_stopped"),
            patch("ai.agent.runner.complete_with_tools", return_value=completion) as provider,
            patch("ai.tasks._handle_failure", wraps=_handle_failure) as failure,
            patch("ai.agent.handlers.patch_action_draft", **handler_patch),
        ):
            try:
                run_goplan_ai_interaction(str(self.interaction.id))
            finally:
                self.interaction.refresh_from_db()
        return provider, failure

    def test_expected_draft_errors_finish_without_retry(self):
        errors = (
            AIActionDraft.DoesNotExist, AIActionDraftForbiddenError("x"),
            AIActionDraftExpiredError("x"), AIActionDraftNotReadyError("x"),
            AIActionDraftPatchFieldNotAllowedError(["collector_id"]),
            AIActionDraftFieldValidationError({"total_amount": "PrivateDetail"}),
            AIActionDraftTargetNotFoundError("x"), TripTerminalError("x"),
        )
        for error in errors:
            with self.subTest(error=type(error).__name__ if not isinstance(error, type) else error.__name__):
                AIInteraction.objects.filter(pk=self.interaction.pk).update(
                    status=AIInteractionStatus.PENDING, response_message=None, error_code=None,
                    attempt_count=0, lock_expires_at=timezone.now() + timedelta(minutes=2),
                )
                provider, failure = self.run_turn(side_effect=error)
                self.assertEqual(provider.call_count, 1)
                failure.assert_not_called()
                self.assertEqual(self.interaction.status, AIInteractionStatus.SUCCEEDED)
                self.assertIsNone(self.interaction.error_code)
                self.assertNotIn("PrivateDetail", self.interaction.response_message.content)

    def test_unexpected_handler_failure_keeps_internal_error_retry(self):
        with self.assertRaises(DeepSeekProviderError):
            self.run_turn(side_effect=RuntimeError("boom"))
        self.assertEqual(self.interaction.status, AIInteractionStatus.PENDING)
        self.assertEqual(self.interaction.error_code, AIInteractionErrorCode.INTERNAL_ERROR)


class RetryPolicyTests(TestCase):
    """Tests for the differentiated retry policy per error_code.

    When calling the Celery task directly (not via .apply()), task.retry()
    raises the underlying exc (DeepSeekProviderError) rather than Retry.
    Retry tests assert on DeepSeekProviderError being raised and
    finish_interaction_failure NOT being called. No-retry tests assert the
    interaction ends up FAILED.
    """

    def setUp(self):
        self.interaction = _make_interaction()

    # -------- Retryable error codes --------

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.finish_interaction_failure")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_rate_limit_triggers_retry_not_finish(
        self, mock_agent, mock_finish, _ts, _tp
    ):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.RATE_LIMIT
        )
        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(str(self.interaction.id))
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.status, AIInteractionStatus.PENDING)
        self.assertGreater(self.interaction.lock_expires_at, timezone.now())
        self.assertEqual(
            self.interaction.error_code,
            AIInteractionErrorCode.RATE_LIMIT,
        )
        mock_finish.assert_not_called()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.finish_interaction_failure")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_provider_unavailable_triggers_retry_not_finish(
        self, mock_agent, mock_finish, _ts, _tp
    ):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.PROVIDER_UNAVAILABLE
        )
        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(str(self.interaction.id))
        mock_finish.assert_not_called()

    def test_retryable_failure_keeps_lock_until_scheduled_retry(self):
        task = SimpleNamespace(
            request=SimpleNamespace(retries=0),
            retry=Mock(side_effect=DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_UNAVAILABLE)),
        )

        with self.assertRaises(DeepSeekProviderError):
            _handle_failure(
                task,
                interaction=self.interaction,
                error_code=AIInteractionErrorCode.PROVIDER_UNAVAILABLE,
            )

        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.status, AIInteractionStatus.PENDING)
        self.assertGreater(self.interaction.lock_expires_at, timezone.now())
        task.retry.assert_called_once()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.finish_interaction_failure")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_timeout_triggers_retry_not_finish(
        self, mock_agent, mock_finish, _ts, _tp
    ):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.TIMEOUT
        )
        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(str(self.interaction.id))
        mock_finish.assert_not_called()

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.finish_interaction_failure")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_provider_bad_response_triggers_retry_not_finish(
        self, mock_agent, mock_finish, _ts, _tp
    ):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.PROVIDER_BAD_RESPONSE
        )
        with self.assertRaises(DeepSeekProviderError):
            run_goplan_ai_interaction(str(self.interaction.id))
        mock_finish.assert_not_called()

    def test_exhausted_retryable_error_finishes_with_original_error_code(self):
        task = SimpleNamespace(
            request=SimpleNamespace(retries=1),
            retry=Mock(side_effect=AssertionError("retry should not be called")),
        )

        _handle_failure(
            task,
            interaction=self.interaction,
            error_code=AIInteractionErrorCode.PROVIDER_BAD_RESPONSE,
        )

        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.status, AIInteractionStatus.FAILED)
        self.assertEqual(
            self.interaction.error_code,
            AIInteractionErrorCode.PROVIDER_BAD_RESPONSE,
        )
        self.assertIsNotNone(self.interaction.response_message_id)
        self.assertEqual(
            self.interaction.response_message.content,
            message_for_error_code(AIInteractionErrorCode.PROVIDER_BAD_RESPONSE),
        )
        task.retry.assert_not_called()

    # -------- Non-retryable error codes --------

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_insufficient_balance_does_not_retry(self, mock_agent, _ts, _tp):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.INSUFFICIENT_BALANCE
        )
        run_goplan_ai_interaction(str(self.interaction.id))
        self.interaction.refresh_from_db()
        self.assertEqual(
            self.interaction.error_code, AIInteractionErrorCode.INSUFFICIENT_BALANCE
        )
        self.assertEqual(self.interaction.status, AIInteractionStatus.FAILED)

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_config_missing_does_not_retry(self, mock_agent, _ts, _tp):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.CONFIG_MISSING
        )
        run_goplan_ai_interaction(str(self.interaction.id))
        self.interaction.refresh_from_db()
        self.assertEqual(
            self.interaction.error_code, AIInteractionErrorCode.CONFIG_MISSING
        )
        self.assertEqual(self.interaction.status, AIInteractionStatus.FAILED)

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_tool_unknown_does_not_retry(self, mock_agent, _ts, _tp):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.TOOL_UNKNOWN
        )
        run_goplan_ai_interaction(str(self.interaction.id))
        self.interaction.refresh_from_db()
        self.assertEqual(
            self.interaction.error_code, AIInteractionErrorCode.TOOL_UNKNOWN
        )
        self.assertEqual(self.interaction.status, AIInteractionStatus.FAILED)

    @patch("ai.tasks.push_ai_typing_stopped")
    @patch("ai.tasks.push_ai_typing_started")
    @patch("ai.tasks.run_goplan_ai_agent")
    def test_tool_validation_failed_does_not_retry(self, mock_agent, _ts, _tp):
        mock_agent.return_value = AgentRunResult(
            error_code=AIInteractionErrorCode.TOOL_VALIDATION_FAILED
        )

        run_goplan_ai_interaction(str(self.interaction.id))

        self.interaction.refresh_from_db()
        self.assertEqual(
            self.interaction.error_code,
            AIInteractionErrorCode.TOOL_VALIDATION_FAILED,
        )
        self.assertEqual(self.interaction.status, AIInteractionStatus.FAILED)
        self.assertIsNotNone(self.interaction.response_message_id)


class UnclaimedRecoveryLockTests(TransactionTestCase):
    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_unclaimed_prompt_fails_while_recovery_still_holds_its_lock(self, mock_delay):
        interaction = _make_interaction()
        AIInteraction.objects.filter(pk=interaction.pk).update(
            lock_expires_at=timezone.now() - timedelta(seconds=1),
            created_at=timezone.now() - timedelta(minutes=11),
        )
        from ai.lifecycle import finish_interaction_failure as real_finish
        seen = {}

        def worker_claim_attempt():
            # A worker claiming the prompt locks the same row.
            try:
                with transaction.atomic():
                    AIInteraction.objects.select_for_update(nowait=True).get(pk=interaction.pk)
                return "claimed"
            except DatabaseError as exc:
                # Only "lock not available" proves recovery still held the row.
                if getattr(exc.__cause__, "sqlstate", None) != "55P03":
                    raise
                return "blocked"
            finally:
                connections.close_all()

        def finish(**kwargs):
            with ThreadPoolExecutor(max_workers=1) as pool:
                seen["worker"] = pool.submit(worker_claim_attempt).result(timeout=10)
            return real_finish(**kwargs)

        with patch("ai.lifecycle.finish_interaction_failure", side_effect=finish):
            self.assertEqual(ai_services.recover_stale_ai_interactions()["failed"], 1)

        self.assertEqual(seen["worker"], "blocked")
        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.FAILED)
        mock_delay.assert_not_called()
