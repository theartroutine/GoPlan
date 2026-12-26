"""Withdrawn @GoPlanAI requests finish quietly, with a fake provider."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.db import connections
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from ai.agent.context import build_agent_context_bundle
from ai.agent.runner import AgentRunResult, run_goplan_ai_agent
from ai.deepseek import DeepSeekProviderError, DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from ai.lifecycle import (
    claim_interaction_for_run,
    finish_interaction_failure,
    finish_interaction_success,
    release_interaction_for_retry,
)
from ai.models import AIActionDraft, AIInteraction, AIInteractionErrorCode, AIInteractionStatus
from ai.services import ensure_ai_prompt_available, recover_stale_ai_interactions
from ai.tasks import run_goplan_ai_interaction
from chat.models import ChatMessage, ChatMessageSenderKind
from chat.services import delete_message_for_everyone, hide_messages_for_user, send_chat_message
from test_helpers import create_completed_user
from trips.models import TripRole
from trips.services import create_trip
from trips.services.membership import leave_trip, remove_member

WITHDRAWALS = ("deleted", "hidden", "left", "removed", "left_and_rejoined")


def _result(*calls, text=None):
    return DeepSeekToolResult(
        text=text,
        tool_calls=[ToolCallParsed(id=f"call_{i}", name=name, arguments_json=args)
                    for i, (name, args) in enumerate(calls)],
        usage=DeepSeekUsage(input_tokens=5, output_tokens=2, total_tokens=7),
        finish_reason="tool_calls" if calls else "stop",
    )


EXPENSE = ("create_expense", '{"title":"Taxi","total_amount":"200000"}')
REPLY = ("respond_to_user", '{"message":"Late answer"}')


class WithdrawalMixin:
    def make_trip(self):
        self.captain = create_completed_user(f"cap-{uuid4().hex[:8]}@example.test", "captain", "W" + uuid4().hex[:5])
        self.member = create_completed_user(f"mem-{uuid4().hex[:8]}@example.test", "member", "W" + uuid4().hex[:5])
        self.trip = create_trip(
            captain=self.captain, name="Withdrawn", destination="Hue",
            start_date=date(2027, 1, 10), end_date=date(2027, 1, 12), timezone="Asia/Ho_Chi_Minh",
        )
        self.trip.memberships.create(user=self.member, role=TripRole.MEMBER)

    def ask(self, prompt="Add a taxi expense of 200000"):
        message, _ = send_chat_message(
            user=self.member, trip_id=self.trip.pk, content="@GoPlanAI " + prompt, client_message_id=uuid4(),
        )
        return AIInteraction.objects.get(prompt_message=message)

    def withdraw(self, interaction, how):
        if how == "deleted":
            delete_message_for_everyone(
                user=self.member, trip_id=self.trip.pk, message_id=interaction.prompt_message_id,
            )
        elif how == "hidden":
            hide_messages_for_user(user=self.member, trip_id=self.trip.pk, message_ids=[interaction.prompt_message_id])
        elif how == "left":
            leave_trip(self.trip.pk, self.member)
        elif how == "left_and_rejoined":
            # Accepting a new invitation creates a fresh membership row.
            leave_trip(self.trip.pk, self.member)
            self.trip.memberships.create(user=self.member, role=TripRole.MEMBER)
        else:
            remove_member(self.trip.pk, self.member.pk, self.captain)

    def assert_quiet(self, interaction):
        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.FAILED)
        self.assertIsNone(interaction.error_code)
        self.assertIsNone(interaction.response_message_id)
        self.assertIsNotNone(interaction.completed_at)
        self.assertFalse(ChatMessage.objects.filter(trip=self.trip, sender_kind=ChatMessageSenderKind.AI).exists())
        self.assertFalse(AIActionDraft.objects.filter(interaction=interaction).exists())
        ensure_ai_prompt_available(self.trip)  # The trip is no longer busy.


class ClarificationTests(WithdrawalMixin, TestCase):
    def setUp(self):
        self.make_trip()
        self.provider = self.enterContext(patch("ai.agent.runner.complete_with_tools"))
        self.build = self.enterContext(
            patch("ai.agent.runner.build_agent_context_bundle", wraps=build_agent_context_bundle)
        )

    def test_visible_clarification_skips_context(self):
        interaction = claim_interaction_for_run(self.ask("ok").pk)
        result = run_goplan_ai_agent(interaction=interaction)
        self.assertEqual(result, AgentRunResult(message_text="Bạn muốn mình nói rõ hơn về phần nào?"))
        self.build.assert_not_called()
        self.provider.assert_not_called()

    def test_hidden_clarification_is_abandoned(self):
        interaction = claim_interaction_for_run(self.ask("không cần").pk)
        self.withdraw(interaction, "hidden")
        self.assertEqual(run_goplan_ai_agent(interaction=interaction), AgentRunResult(abandoned=True))
        self.build.assert_not_called()
        self.provider.assert_not_called()

    def test_revoked_access_still_fails_before_visibility_check(self):
        interaction = claim_interaction_for_run(self.ask("không cần").pk)
        self.withdraw(interaction, "removed")
        result = run_goplan_ai_agent(interaction=interaction)
        self.assertEqual(result, AgentRunResult(error_code=AIInteractionErrorCode.INTERNAL_ERROR))
        self.build.assert_not_called()
        self.provider.assert_not_called()

    def test_ordinary_question_still_builds_context(self):
        interaction = claim_interaction_for_run(self.ask("How much did we spend?").pk)
        self.provider.return_value = _result(REPLY)
        result = run_goplan_ai_agent(interaction=interaction)
        self.assertEqual(result, AgentRunResult(message_text="Late answer"))
        self.build.assert_called_once()
        self.provider.assert_called_once()


@patch("ai.tasks.push_ai_typing_stopped")
@patch("ai.tasks.push_ai_typing_started")
class WithdrawnPromptTaskTests(WithdrawalMixin, TestCase):
    def setUp(self):
        self.make_trip()
        self.provider = self.enterContext(patch("ai.agent.runner.complete_with_tools"))

    def test_withdrawn_before_claim_never_starts(self, started, stopped):
        for how in WITHDRAWALS:
            with self.subTest(how=how):
                self.make_trip()
                interaction = self.ask()
                self.withdraw(interaction, how)
                run_goplan_ai_interaction(str(interaction.pk))
                self.assert_quiet(interaction)
                self.provider.assert_not_called()
                started.assert_not_called()
                stopped.assert_not_called()

    def test_late_provider_response_after_withdrawal_is_dropped(self, started, stopped):
        for how in WITHDRAWALS:
            for calls in ((EXPENSE,), (REPLY,)):
                with self.subTest(how=how, tool=calls[0][0]):
                    self.make_trip()
                    started.reset_mock()
                    stopped.reset_mock()
                    interaction = self.ask()

                    def wait(*args, interaction=interaction, how=how, calls=calls, **kwargs):
                        self.withdraw(interaction, how)
                        return _result(*calls)

                    self.provider.reset_mock()
                    self.provider.side_effect = wait
                    run_goplan_ai_interaction(str(interaction.pk))
                    self.assert_quiet(interaction)
                    self.provider.assert_called_once()
                    started.assert_called_once()
                    stopped.assert_called_once()

    def test_provider_error_after_withdrawal_is_not_retried(self, started, stopped):
        for how in WITHDRAWALS:
            for code in (AIInteractionErrorCode.PROVIDER_UNAVAILABLE, AIInteractionErrorCode.INSUFFICIENT_BALANCE):
                with self.subTest(how=how, code=code):
                    self.make_trip()
                    interaction = self.ask()

                    def fail(*args, interaction=interaction, how=how, code=code, **kwargs):
                        self.withdraw(interaction, how)
                        raise DeepSeekProviderError(code)

                    self.provider.reset_mock()
                    self.provider.side_effect = fail
                    run_goplan_ai_interaction(str(interaction.pk))  # A retry would raise here.
                    self.assert_quiet(interaction)
                    self.provider.assert_called_once()

    def test_withdrawn_after_claim_skips_local_itinerary_and_provider(self, started, stopped):
        for how in WITHDRAWALS:
            for prompt in ("Optimize day 2", "Add a taxi expense of 200000", "không cần"):
                with self.subTest(how=how, prompt=prompt):
                    self.make_trip()
                    self.provider.reset_mock()
                    interaction = self.ask(prompt)
                    started.side_effect = lambda *_, interaction=interaction, how=how: self.withdraw(interaction, how)
                    run_goplan_ai_interaction(str(interaction.pk))  # A retry would raise here.
                    started.side_effect = None
                    self.assert_quiet(interaction)
                    self.provider.assert_not_called()

    def test_withdrawn_between_retries_never_calls_the_provider_again(self, started, stopped):
        interaction = self.ask()
        self.provider.side_effect = DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_UNAVAILABLE)
        with self.assertRaises(DeepSeekProviderError):  # Direct calls raise the scheduled retry.
            run_goplan_ai_interaction(str(interaction.pk))
        interaction.refresh_from_db()
        self.assertEqual(interaction.status, AIInteractionStatus.PENDING)
        self.withdraw(interaction, "hidden")
        self.provider.reset_mock()
        run_goplan_ai_interaction(str(interaction.pk))
        self.assert_quiet(interaction)
        self.provider.assert_not_called()

    def test_stale_claim_leaves_the_new_owner_alone(self, started, stopped):
        # A newer claim or the stale recovery owns the row once this worker loses it,
        # even when the prompt is withdrawn meanwhile.
        for loss in ("reclaimed", "recovered", "reclaimed_then_withdrawn", "expired"):
            for outcome in ("reply", "retryable", "final"):
                with self.subTest(loss=loss, outcome=outcome):
                    self.make_trip()
                    interaction = self.ask()
                    seen = {}

                    def lose_claim(*args, interaction=interaction, loss=loss, outcome=outcome, seen=seen, **kwargs):
                        if loss == "expired":
                            # The lease runs out during the provider wait, before any recovery.
                            seen["clock"] = patch("django.utils.timezone.now",
                                                  return_value=timezone.now() + timedelta(hours=1))
                            seen["clock"].start()
                        elif loss == "recovered":
                            # Stale recovery renews the lease when it requeues the row.
                            AIInteraction.objects.filter(pk=interaction.pk).update(
                                status=AIInteractionStatus.PENDING, lock_expires_at=timezone.now() + timedelta(minutes=5),
                            )
                        else:
                            AIInteraction.objects.filter(pk=interaction.pk).update(attempt_count=2)
                            AIActionDraft.objects.create(
                                trip=self.trip, interaction=interaction, requested_by=self.member,
                                required_confirmation="CAPTAIN", action_type="CREATE_EXPENSE",
                                expires_at=timezone.now() + timedelta(hours=1),
                            )
                        if loss == "reclaimed_then_withdrawn":
                            self.withdraw(interaction, "hidden")
                        seen["lock"] = AIInteraction.objects.get(pk=interaction.pk).lock_expires_at
                        if outcome == "retryable":
                            raise DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_UNAVAILABLE)
                        if outcome == "final":
                            raise DeepSeekProviderError(AIInteractionErrorCode.INSUFFICIENT_BALANCE)
                        return _result(EXPENSE)

                    self.provider.side_effect = lose_claim
                    try:
                        run_goplan_ai_interaction(str(interaction.pk))  # A retry would raise here.
                    finally:
                        if "clock" in seen:
                            seen["clock"].stop()
                    after = AIInteraction.objects.get(pk=interaction.pk)
                    expected = {"recovered": (AIInteractionStatus.PENDING, 1), "expired": (
                        AIInteractionStatus.RUNNING, 1)}.get(loss, (AIInteractionStatus.RUNNING, 2))
                    self.assertEqual((after.status, after.attempt_count), expected)
                    self.assertEqual(after.lock_expires_at, seen["lock"])
                    self.assertIsNone(after.response_message_id)
                    self.assertIsNone(after.error_code)
                    self.assertEqual((after.latency_ms, after.total_tokens), (None, None))  # No stale telemetry.
                    drafts = AIActionDraft.objects.filter(interaction=interaction).count()
                    self.assertEqual(drafts, 0 if loss in ("recovered", "expired") else 1)

    def test_unexplained_abandon_with_visible_prompt_is_a_real_failure(self, started, stopped):
        interaction = self.ask()
        with patch("ai.tasks.run_goplan_ai_agent", return_value=AgentRunResult(abandoned=True)):
            with self.assertRaises(DeepSeekProviderError):  # INTERNAL_ERROR keeps its retry.
                run_goplan_ai_interaction(str(interaction.pk))
        interaction.refresh_from_db()
        self.assertEqual(
            (interaction.status, interaction.error_code),
            (AIInteractionStatus.PENDING, AIInteractionErrorCode.INTERNAL_ERROR),
        )

    def test_posted_response_survives_later_withdrawal(self, started, stopped):
        interaction = self.ask()
        self.provider.return_value = _result(REPLY)
        run_goplan_ai_interaction(str(interaction.pk))
        interaction.refresh_from_db()
        reply = interaction.response_message
        self.assertEqual(reply.content, "Late answer")
        self.withdraw(interaction, "deleted")
        run_goplan_ai_interaction(str(interaction.pk))
        self.assertEqual(finish_interaction_failure(interaction=interaction, error_code="TIMEOUT").pk, reply.pk)
        interaction.refresh_from_db()
        self.assertEqual((interaction.status, interaction.response_message_id),
                         (AIInteractionStatus.SUCCEEDED, reply.pk))
        reply.refresh_from_db()
        self.assertIsNone(reply.deleted_for_everyone_at)
        self.assertEqual(ChatMessage.objects.filter(sender_kind=ChatMessageSenderKind.AI).count(), 1)


class WithdrawnPublicationTests(WithdrawalMixin, TestCase):
    def setUp(self):
        self.make_trip()

    def claimed_with_draft(self):
        interaction = claim_interaction_for_run(self.ask().pk)
        AIActionDraft.objects.create(
            trip=self.trip, interaction=interaction, requested_by=self.member, required_confirmation="CAPTAIN",
            action_type="CREATE_EXPENSE", payload={"title": "Taxi"},
            expires_at=timezone.now() + timedelta(hours=1),
        )
        return interaction

    def test_publication_rechecks_withdrawal(self):
        for publish in ("success", "failure", "retry"):
            with self.subTest(publish=publish):
                self.make_trip()
                interaction = self.claimed_with_draft()
                self.withdraw(interaction, "deleted")
                if publish == "success":
                    self.assertIsNone(finish_interaction_success(interaction=interaction, message_text="Late"))
                elif publish == "failure":
                    self.assertIsNone(finish_interaction_failure(interaction=interaction, error_code="TIMEOUT"))
                else:
                    self.assertFalse(release_interaction_for_retry(
                        interaction=interaction, error_code="TIMEOUT", retry_after_seconds=5,
                    ))
                self.assert_quiet(interaction)
                # A later publication cannot resurrect the withdrawn request.
                self.assertIsNone(finish_interaction_success(interaction=interaction, message_text="Later"))
                self.assertIsNone(finish_interaction_failure(interaction=interaction, error_code="TIMEOUT"))
                self.assertIsNone(claim_interaction_for_run(interaction.pk))
                self.assert_quiet(interaction)

    def test_late_worker_drafts_on_a_closed_row_are_removed(self):
        # Another delivery closed the row while this worker still produced a draft.
        for publish in ("success", "failure", "retry"):
            with self.subTest(publish=publish):
                self.make_trip()
                interaction = self.claimed_with_draft()
                AIInteraction.objects.filter(pk=interaction.pk).update(
                    status=AIInteractionStatus.FAILED, completed_at=timezone.now(), lock_expires_at=timezone.now(),
                )
                if publish == "success":
                    self.assertIsNone(finish_interaction_success(interaction=interaction, message_text="Late"))
                elif publish == "failure":
                    self.assertIsNone(finish_interaction_failure(interaction=interaction, error_code="TIMEOUT"))
                else:
                    self.assertFalse(release_interaction_for_retry(
                        interaction=interaction, error_code="TIMEOUT", retry_after_seconds=5,
                    ))
                self.assertFalse(AIActionDraft.objects.filter(interaction=interaction).exists())
                self.assertFalse(ChatMessage.objects.filter(trip=self.trip, sender_kind=ChatMessageSenderKind.AI).exists())

    @patch("ai.tasks.run_goplan_ai_interaction.delay")
    def test_stale_recovery_closes_withdrawn_prompt_without_retry_or_error(self, delay):
        for attempts in (1, 99):
            with self.subTest(attempts=attempts):
                self.make_trip()
                interaction = self.claimed_with_draft()
                self.withdraw(interaction, "left")
                AIInteraction.objects.filter(pk=interaction.pk).update(
                    attempt_count=attempts, lock_expires_at=timezone.now() - timedelta(seconds=1),
                )
                self.assertEqual(recover_stale_ai_interactions()["failed"], 1)
                delay.assert_not_called()
                self.assert_quiet(interaction)


@patch("ai.tasks.push_ai_typing_stopped")
@patch("ai.tasks.push_ai_typing_started")
class WithdrawnDuringProviderWaitTransactionTests(WithdrawalMixin, TransactionTestCase):
    """The withdrawal commits on another connection while the provider call is in flight."""

    def test_committed_withdrawal_from_another_connection_wins(self, started, stopped):
        self.make_trip()
        with patch("chat.services.enqueue_ai_interaction_after_commit"):  # No broker in this test.
            interaction = self.ask()

        def withdraw_elsewhere():
            try:
                self.withdraw(interaction, "deleted")
            finally:
                connections.close_all()

        def wait(*args, **kwargs):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pool.submit(withdraw_elsewhere).result(timeout=10)
            return _result(EXPENSE, REPLY)

        with patch("ai.agent.runner.complete_with_tools", side_effect=wait) as provider:
            run_goplan_ai_interaction(str(interaction.pk))
        self.assert_quiet(interaction)
        provider.assert_called_once()
        stopped.assert_called_once()


@patch("ai.tasks.push_ai_typing_stopped")
@patch("ai.tasks.push_ai_typing_started")
class WithdrawnDraftUpdateTests(WithdrawalMixin, TestCase):
    """Withdrawal outranks filling a draft and its expected business-error reply."""

    def setUp(self):
        self.make_trip()
        self.provider = self.enterContext(patch("ai.agent.runner.complete_with_tools"))
        self.provider.return_value = _result(("create_expense", '{"title":"Lunch"}'))
        first = self.ask('Create expense "Lunch"')
        run_goplan_ai_interaction(str(first.pk))
        self.draft = AIActionDraft.objects.get(interaction=first, response_message__isnull=False)
        self.assertEqual(self.draft.status, "NEEDS_INFO")
        self.fill = _result(("update_action_draft", json.dumps(
            {"draft_id": str(self.draft.pk), "fields": {"total_amount": "5000"}},
        )))
        self.provider.reset_mock()

    def snapshot(self):
        self.draft.refresh_from_db()
        return self.draft.status, self.draft.payload, self.draft.missing_fields

    def replies(self):
        return ChatMessage.objects.filter(trip=self.trip, sender_kind=ChatMessageSenderKind.AI).count()

    def test_withdrawal_during_provider_wait_prevents_the_edit(self, started, stopped):
        before, replies = self.snapshot(), self.replies()
        interaction = self.ask("Lunch was 5000")

        def wait(*args, **kwargs):
            self.withdraw(interaction, "deleted")
            return self.fill

        self.provider.side_effect = wait
        with patch("ai.agent.handlers.patch_action_draft") as handler:
            run_goplan_ai_interaction(str(interaction.pk))
        handler.assert_not_called()
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.replies(), replies)
        self.provider.assert_called_once()
        interaction.refresh_from_db()
        self.assertEqual((interaction.status, interaction.response_message_id), (AIInteractionStatus.FAILED, None))

    def test_withdrawal_drops_a_late_business_error_reply_but_active_requests_get_it(self, started, stopped):
        from ai import tasks
        from ai.agent.draft_validation import AIActionDraftFieldValidationError

        error = AIActionDraftFieldValidationError({"total_amount": "PrivateDetail"})
        for withdrawn in (True, False):
            with self.subTest(withdrawn=withdrawn):
                before, replies = self.snapshot(), self.replies()
                interaction = self.ask("Lunch was 5000")
                real_finish = tasks.finish_interaction_success

                def publish(**kwargs):
                    if withdrawn:  # Withdrawn after the tools, just before publication.
                        self.withdraw(interaction, "hidden")
                    return real_finish(**kwargs)

                self.provider.reset_mock()
                self.provider.side_effect = None
                self.provider.return_value = self.fill
                with (
                    patch("ai.agent.handlers.patch_action_draft", side_effect=error) as handler,
                    patch("ai.tasks.finish_interaction_success", side_effect=publish),
                ):
                    run_goplan_ai_interaction(str(interaction.pk))  # A retry would raise here.
                handler.assert_called_once()
                self.provider.assert_called_once()
                self.assertEqual(self.snapshot(), before)
                interaction.refresh_from_db()
                if withdrawn:
                    self.assertEqual(self.replies(), replies)
                    self.assertEqual(
                        (interaction.status, interaction.response_message_id), (AIInteractionStatus.FAILED, None),
                    )
                else:
                    self.assertEqual(self.replies(), replies + 1)
                    self.assertEqual(interaction.status, AIInteractionStatus.SUCCEEDED)
                    self.assertTrue(interaction.response_message.content.strip())
                    self.assertNotIn("PrivateDetail", interaction.response_message.content)
