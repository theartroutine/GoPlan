"""The worker and stale recovery share one retry budget, whichever reaches a deadline first."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from celery.exceptions import Retry
from django.db import connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from ai.agent.runner import AgentRunResult
from ai.lifecycle import InteractionAlreadyRunningError, claim_interaction_for_run, release_interaction_for_retry
from ai.models import AIActionDraft, AIInteraction, AIInteractionErrorCode as Code, AIInteractionStatus as Status
from ai.services import (
    AI_LOCK_TTL,
    RETRY_BACKOFF,
    enqueue_ai_interaction,
    message_for_error_code,
    recover_stale_ai_interactions,
)
from ai.tasks import run_goplan_ai_interaction
from ai.tests.test_tasks import _make_interaction
from chat.models import ChatMessage
from trips.models import Trip

RECOVERY_FIRST, WORKER_FIRST = "recovery first", "worker first"


class FakeBrokerMixin:
    """A fake clock and broker around the real task, Celery retry rules and database."""

    def setUp(self):
        self.interaction = _make_interaction()
        self.start = self.now = timezone.now()
        self.queue = []  # (due, retries), in publication order
        self.claims = []  # seconds since the start of each run that reached the agent
        self.outcome = Code.TIMEOUT
        for target, replacement in (
            ("django.utils.timezone.now", lambda: self.now),
            ("ai.tasks.run_goplan_ai_agent", self.agent),
            ("ai.tasks.push_ai_typing_started", lambda _: None),
            ("ai.tasks.push_ai_typing_stopped", lambda _: None),
            ("ai.tasks.run_goplan_ai_interaction.delay", self.publish),
            ("celery.canvas.Signature.apply_async", lambda _: None),
        ):
            self.enterContext(patch(target, replacement))

    def agent(self, *, interaction):
        self.claims.append(self.elapsed())
        if isinstance(self.outcome, str):
            return AgentRunResult(error_code=self.outcome)
        return self.outcome

    def elapsed(self):
        return round((self.now - self.start).total_seconds())

    def at(self, seconds):
        self.now = self.start + timedelta(seconds=seconds)

    def publish(self, _interaction_id):
        self.queue.append((self.now, 0))
        return SimpleNamespace(id=f"job-{len(self.queue)}")

    def deliver(self, retries=0):
        """Run one delivery the way a worker does and queue the retry it asks for."""
        task, args = run_goplan_ai_interaction, (str(self.interaction.pk),)
        task.push_request(id="job", retries=retries, args=args, kwargs={}, called_directly=False, is_eager=False)
        try:
            task.run(*args)
        except Retry as retry:
            self.queue.append((self.now + timedelta(seconds=retry.when), retry.sig.options["retries"]))
        finally:
            task.pop_request()

    def run_until_quiet(self, order):
        """Deliver every job when due. Recovery runs at the same instant, before or after it."""
        for _ in range(60):
            if not self.queue:
                break
            due, retries = self.queue.pop(self.queue.index(min(self.queue, key=lambda job: job[0])))
            self.now = max(self.now, due)
            if order == RECOVERY_FIRST:
                recover_stale_ai_interactions()
            self.deliver(retries)
            if order == WORKER_FIRST:
                recover_stale_ai_interactions()
        self.assertEqual(self.queue, [])

    def update(self, **values):
        AIInteraction.objects.filter(pk=self.interaction.pk).update(**values)

    def row(self):
        self.interaction.refresh_from_db()
        # Only a waiting retry may hold the marker, never running or finished work.
        self.assertEqual(
            self.interaction.celery_task_id == RETRY_BACKOFF,
            self.interaction.status == Status.PENDING and self.interaction.attempt_count > 0,
        )
        return self.interaction.status, self.interaction.attempt_count, self.interaction.error_code

    def replies(self):
        return list(ChatMessage.objects.filter(sender_kind="AI").values_list("content", flat=True))

    def restart(self):
        ChatMessage.objects.filter(sender_kind="AI").delete()
        self.queue.clear()
        self.claims.clear()
        self.start = self.now
        self.update(
            status=Status.PENDING, response_message=None, error_code=None, attempt_count=0, completed_at=None,
            started_at=None, celery_task_id="", created_at=self.now, lock_expires_at=self.now + AI_LOCK_TTL,
        )


@override_settings(GOPLAN_AI_MAX_ATTEMPTS=4)
class RetryBudgetTests(FakeBrokerMixin, TestCase):
    def test_both_orders_spend_the_same_claims_and_post_one_reply(self):
        cases = (
            (4, Code.TIMEOUT, [0, 5, 25, 85]),
            (4, Code.PROVIDER_UNAVAILABLE, [0, 5, 25, 85]),
            (3, Code.TIMEOUT, [0, 5, 25]),
            (1, Code.TIMEOUT, [0]),
            # Shorter policies end before the shared cap.
            (4, Code.RATE_LIMIT, [0, 30, 60]),
            (4, Code.INTERNAL_ERROR, [0, 10]),
            (4, Code.PROVIDER_BAD_RESPONSE, [0, 0]),
        )
        for cap, code, claims in cases:
            for order in (RECOVERY_FIRST, WORKER_FIRST):
                with self.subTest(cap=cap, code=code, order=order), self.settings(GOPLAN_AI_MAX_ATTEMPTS=cap):
                    self.restart()
                    self.outcome = code
                    self.publish(None)
                    self.run_until_quiet(order)
                    self.assertEqual(self.claims, claims)
                    self.assertEqual(self.row(), (Status.FAILED, len(claims), code))
                    self.assertEqual(self.replies(), [message_for_error_code(code)])

    def test_waiting_for_another_run_spends_no_attempt(self):
        # Five lock waits happened before this delivery claimed the prompt.
        self.deliver(retries=5)
        self.assertEqual(self.row(), (Status.PENDING, 1, Code.TIMEOUT))
        self.assertEqual(self.queue, [(self.start + timedelta(seconds=5), 6)])

    def test_a_duplicate_delivery_waits_for_the_scheduled_retry(self):
        self.deliver()
        self.at(4)
        self.assertEqual(recover_stale_ai_interactions()["recovered"], 0)
        self.deliver()
        self.assertEqual((self.claims, self.row()), ([0], (Status.PENDING, 1, Code.TIMEOUT)))

        self.at(5)
        self.outcome = AgentRunResult(message_text="Answer")
        self.deliver(retries=1)
        self.at(14)
        self.deliver(retries=1)  # The duplicate returns after the reply.
        self.assertEqual((self.claims, self.row()), ([0, 5], (Status.SUCCEEDED, 2, None)))
        self.assertEqual(self.replies(), ["Answer"])

    def test_the_last_run_can_answer_after_a_failure_that_beat_the_publisher(self):
        def publish_and_fail_at_once(_interaction_id):
            self.deliver()
            return SimpleNamespace(id="job")

        with patch("ai.tasks.run_goplan_ai_interaction.delay", publish_and_fail_at_once):
            self.assertTrue(enqueue_ai_interaction(self.interaction))
        self.assertEqual(self.row(), (Status.PENDING, 1, Code.TIMEOUT))
        self.deliver()  # A duplicate still waits.
        self.assertEqual(self.claims, [0])

        self.queue = self.queue[:1]
        for due in (5, 25, 85):
            self.at(due)
            if due == 85:
                self.outcome = AgentRunResult(message_text="Answer")
            self.deliver(self.queue.pop()[1])
        self.assertEqual((self.claims, self.queue), ([0, 5, 25, 85], []))
        self.assertEqual(self.row(), (Status.SUCCEEDED, 4, None))
        self.assertEqual(self.interaction.celery_task_id, "job")
        self.assertEqual(self.replies(), ["Answer"])

    def test_a_prompt_withdrawn_during_its_backoff_closes_quietly(self):
        for close in (self.deliver, recover_stale_ai_interactions):
            with self.subTest(close=close.__name__):
                self.restart()
                self.deliver()
                ChatMessage.objects.filter(pk=self.interaction.prompt_message_id).update(
                    deleted_for_everyone_at=self.now,
                )
                self.now += timedelta(seconds=5)
                close()
                self.assertEqual(self.row(), (Status.FAILED, 1, None))
                self.assertEqual((len(self.claims), self.replies()), (1, []))
                ChatMessage.objects.filter(pk=self.interaction.prompt_message_id).update(deleted_for_everyone_at=None)

    def test_queued_work_is_claimable_during_its_lease(self):
        # The first delivery holds a live lease but has no backoff to wait for.
        self.deliver()
        self.assertEqual(self.claims, [0])

        # The scheduled retry was lost. Recovery publishes a job that may start at once.
        self.queue.clear()
        self.at(30)
        self.assertEqual(recover_stale_ai_interactions()["recovered"], 1)
        self.interaction.refresh_from_db()
        self.assertEqual(self.interaction.lock_expires_at, self.now + AI_LOCK_TTL)
        self.assertEqual(self.queue, [(self.now, 0)])
        self.deliver()
        self.assertEqual(self.claims, [0, 30])

    def test_a_redelivery_after_a_crashed_last_run_closes_like_recovery(self):
        for order in (RECOVERY_FIRST, WORKER_FIRST):
            with self.subTest(order=order):
                self.restart()
                self.update(status=Status.RUNNING, attempt_count=4, lock_expires_at=self.now)
                AIActionDraft.objects.create(
                    trip=self.interaction.trip, interaction=self.interaction, action_type="expense.create",
                    required_confirmation="CAPTAIN", expires_at=self.now + timedelta(hours=1),
                )
                self.publish(None)
                self.run_until_quiet(order)
                self.assertEqual((self.claims, self.row()), ([], (Status.FAILED, 4, Code.TASK_ERROR)))
                self.assertEqual(self.replies(), [message_for_error_code(Code.TASK_ERROR)])
                self.assertFalse(AIActionDraft.objects.exists())

    def test_leases_start_after_the_lock_wait(self):
        lock = Trip.objects.select_for_update

        def slow_lock(*args, **kwargs):
            self.now += timedelta(seconds=30)
            return lock(*args, **kwargs)

        with patch.object(Trip.objects, "select_for_update", slow_lock):
            claim = claim_interaction_for_run(self.interaction.pk)
            self.assertEqual(claim.lock_expires_at, self.now + AI_LOCK_TTL)
            release_interaction_for_retry(interaction=claim, error_code=Code.TIMEOUT, retry_after_seconds=5)
            self.interaction.refresh_from_db()
            self.assertEqual(self.interaction.lock_expires_at, self.now + timedelta(seconds=5))
            self.now += timedelta(seconds=5)
            recover_stale_ai_interactions()
            self.interaction.refresh_from_db()
            self.assertEqual(self.interaction.lock_expires_at, self.now + AI_LOCK_TTL)


@override_settings(GOPLAN_AI_MAX_ATTEMPTS=4)
class RetryBudgetRaceTests(FakeBrokerMixin, TransactionTestCase):
    def test_worker_and_recovery_racing_on_the_last_deadline_post_one_reply(self):
        for attempts, claims in ((3, 1), (4, 0)):
            with self.subTest(attempts=attempts):
                self.restart()
                self.update(attempt_count=attempts, error_code=Code.TIMEOUT, lock_expires_at=self.now)
                barrier = threading.Barrier(2)

                def race(action, barrier=barrier):
                    try:
                        barrier.wait(timeout=10)
                        action()
                    finally:
                        connections.close_all()

                with ThreadPoolExecutor(max_workers=2) as pool:
                    for future in [pool.submit(race, self.deliver), pool.submit(race, recover_stale_ai_interactions)]:
                        future.result(timeout=20)
                self.run_until_quiet(WORKER_FIRST)
                self.assertEqual(len(self.claims), claims)
                self.assertEqual(self.row(), (Status.FAILED, 4, Code.TIMEOUT))
                self.assertEqual(len(self.replies()), 1)
