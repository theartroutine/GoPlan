from __future__ import annotations

from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from ai.chat_changes import (
    lock_trip_for_ai_chat_change,
    schedule_chat_message_push,
)
from ai.models import AIActionDraft, AIInteraction, AIInteractionErrorCode, AIInteractionStatus
from ai.services import (
    ACTIVE_AI_STATUSES,
    AI_LOCK_TTL,
    RETRY_BACKOFF,
    has_active_ai_interaction,
    message_for_error_code,
)
from chat.models import ChatMessage, ChatMessageAIStatus, ChatMessageSenderKind
from chat.services import allocate_chat_change_sequence
from trips.models import MemberStatus, Trip, TripMember


def summarize_draft(*, action_type: str, payload: dict, status: str) -> str:
    title = payload.get("title") or action_type
    return f"[{status}] {action_type}: {title[:160]}"


class InteractionAlreadyRunningError(Exception):
    """Raised when another worker still owns this interaction's active lock."""


def requester_left_since_prompt(interaction) -> bool:
    """Leaving or removal withdraws the prompt for good, even if the requester rejoins."""
    return TripMember.objects.filter(
        trip_id=interaction.trip_id,
        user_id=interaction.requested_by_id,
        left_at__gte=interaction.created_at,
    ).exists()


def _prompt_withdrawn(interaction) -> bool:
    """Whether the requester withdrew the prompt. The caller holds the Trip lock.

    Deleting or hiding a message and leaving or removal all lock the Trip row
    first, so this answer stays true until the caller commits.
    """
    actor_id = interaction.requested_by_id
    if actor_id is None or requester_left_since_prompt(interaction):
        return True
    return not (
        ChatMessage.objects.filter(
            pk=interaction.prompt_message_id,
            trip_id=interaction.trip_id,
            deleted_for_everyone_at__isnull=True,
            trip__memberships__user_id=actor_id,
            trip__memberships__status=MemberStatus.ACTIVE,
        )
        .exclude(hidden_for_users__user_id=actor_id)
        .exists()
    )


def _clear_backoff(interaction) -> None:
    if interaction.celery_task_id == RETRY_BACKOFF:
        interaction.celery_task_id = ""


def _finish_withdrawn(interaction, *, now) -> None:
    """Close a withdrawn request without a reply. The caller holds both locks.

    The row is stored as FAILED with no error code and no response message.
    """
    AIActionDraft.objects.filter(interaction=interaction, response_message__isnull=True).delete()
    interaction.status = AIInteractionStatus.FAILED
    interaction.error_code = None
    interaction.completed_at = now
    interaction.lock_expires_at = now
    _clear_backoff(interaction)
    interaction.save(
        update_fields=["status", "error_code", "completed_at", "lock_expires_at", "celery_task_id", "updated_at"]
    )


def close_if_withdrawn(interaction, *, now) -> bool:
    """Close a withdrawn request quietly. The caller holds the Trip and interaction locks."""
    if not _prompt_withdrawn(interaction):
        return False
    _finish_withdrawn(interaction, now=now)
    return True


def _closed_or_withdrawn(locked, *, claim, now) -> bool:
    """Whether a worker must stop. The caller holds both locks.

    claim is the worker's copy from claim time. The worker may only change the
    row while that claim is current: the same attempt and the same unexpired
    lease. A newer claim or the stale recovery renews the lease and owns the row.
    With a current claim, a withdrawn request closes quietly. Stale recovery
    passes claim=None because it already owns the expired row.
    """
    if locked.response_message_id is not None or locked.status not in ACTIVE_AI_STATUSES:
        # Nothing will attach drafts a late worker created after the row closed.
        AIActionDraft.objects.filter(interaction=locked, response_message__isnull=True).delete()
        return True
    if claim is not None and (
        locked.attempt_count != claim.attempt_count
        or locked.lock_expires_at != claim.lock_expires_at
        # Read the clock after both locks are held, since waiting can outlive the lease.
        or locked.lock_expires_at <= timezone.now()
    ):
        return True
    return close_if_withdrawn(locked, now=now)


def abandoned_run_is_failure(interaction) -> bool:
    """Whether a worker that stopped before replying hit a genuine failure.

    Withdrawn requests close quietly and stale claims leave the row to its
    owner. Only a current claim whose prompt is still visible is a failure.
    """
    now = timezone.now()
    with transaction.atomic():
        locked_trip = lock_trip_for_ai_chat_change(trip_id=interaction.trip_id)
        locked = AIInteraction.objects.select_for_update().get(pk=interaction.pk, trip=locked_trip)
        return not _closed_or_withdrawn(locked, claim=interaction, now=now)


def claim_interaction_for_run(interaction_id, *, task_id: str = ""):
    trip_id = (
        AIInteraction.objects.filter(pk=interaction_id)
        .values_list("trip_id", flat=True)
        .first()
    )
    if trip_id is None:
        return None

    with transaction.atomic():
        try:
            Trip.objects.select_for_update().get(pk=trip_id)
        except Trip.DoesNotExist:
            return None

        try:
            interaction = AIInteraction.objects.select_for_update().get(
                pk=interaction_id
            )
        except AIInteraction.DoesNotExist:
            return None

        # Read the clock after both locks are held, so the lease starts now.
        now = timezone.now()
        if interaction.response_message_id is not None:
            return None
        if interaction.status in (
            AIInteractionStatus.SUCCEEDED,
            AIInteractionStatus.FAILED,
        ):
            return None
        if close_if_withdrawn(interaction, now=now):
            # Withdrawn work never starts typing or a provider call.
            return None
        # A queued job also has a live lease, but it can start at once.
        if interaction.lock_expires_at > now and (
            interaction.status == AIInteractionStatus.RUNNING
            or interaction.celery_task_id == RETRY_BACKOFF
        ):
            raise InteractionAlreadyRunningError()
        if has_active_ai_interaction(
            trip_id=interaction.trip_id,
            now=now,
            exclude_interaction_id=interaction.id,
        ):
            raise InteractionAlreadyRunningError()
        if interaction.attempt_count >= settings.GOPLAN_AI_MAX_ATTEMPTS:
            # The last run crashed. Close the prompt the way recovery would.
            finish_interaction_failure(
                interaction=interaction,
                error_code=interaction.error_code or AIInteractionErrorCode.TASK_ERROR,
                recovering=True,
            )
            return None

        interaction.status = AIInteractionStatus.RUNNING
        interaction.started_at = interaction.started_at or now
        interaction.last_attempted_at = now
        interaction.attempt_count += 1
        interaction.celery_task_id = task_id
        interaction.lock_expires_at = now + AI_LOCK_TTL
        interaction.save(
            update_fields=[
                "status",
                "started_at",
                "last_attempted_at",
                "attempt_count",
                "celery_task_id",
                "lock_expires_at",
                "updated_at",
            ]
        )
        if interaction.attempt_count > 1:
            # Drafts stay detached until the reply is posted. A retry after a
            # crash runs the agent again, so drop the earlier attempt's drafts
            # instead of attaching both sets to one reply. A retry can only
            # claim after the lock expires, which assumes GOPLAN_AI_LOCK_TTL_SECONDS
            # is not shorter than CELERY_TASK_TIME_LIMIT.
            AIActionDraft.objects.filter(interaction=interaction, response_message__isnull=True).delete()
    return interaction


def finish_interaction_success(*, interaction, message_text: str) -> ChatMessage | None:
    """Create the AI ChatMessage and attach drafts already persisted by tools.

    Return None without a reply when the request was withdrawn or closed.
    """
    now = timezone.now()
    with transaction.atomic():
        locked_trip = lock_trip_for_ai_chat_change(trip_id=interaction.trip_id)
        claim = interaction
        interaction = AIInteraction.objects.select_for_update().get(
            pk=interaction.pk,
            trip=locked_trip,
        )
        if interaction.response_message_id is not None:
            return interaction.response_message
        if _closed_or_withdrawn(interaction, claim=claim, now=now):
            return None

        content = (message_text or "").strip() or "GoPlanAI"
        change_sequence = allocate_chat_change_sequence(locked_trip=locked_trip)
        message = ChatMessage.objects.create(
            trip=locked_trip,
            sender=None,
            sender_kind=ChatMessageSenderKind.AI,
            sender_display_name_snapshot="GoPlanAI",
            sender_identify_tag_snapshot=None,
            content=content,
            ai_status=ChatMessageAIStatus.SUCCESS,
            change_sequence=change_sequence,
        )
        AIActionDraft.objects.filter(
            interaction=interaction, response_message__isnull=True
        ).update(response_message=message)

        interaction.response_message = message
        interaction.status = AIInteractionStatus.SUCCEEDED
        interaction.error_code = None
        interaction.completed_at = now
        interaction.lock_expires_at = now
        interaction.save(
            update_fields=[
                "response_message",
                "status",
                "error_code",
                "completed_at",
                "lock_expires_at",
            ]
        )
        schedule_chat_message_push(message)
    return message


def release_interaction_for_retry(
    *,
    interaction,
    error_code: str,
    retry_after_seconds: int,
) -> bool:
    """Return False when there is nothing left to retry."""
    with transaction.atomic():
        locked_trip = lock_trip_for_ai_chat_change(trip_id=interaction.trip_id)
        claim = interaction
        interaction = AIInteraction.objects.select_for_update().get(pk=interaction.pk, trip=locked_trip)
        now = timezone.now()
        if _closed_or_withdrawn(interaction, claim=claim, now=now):
            return False
        interaction.status = AIInteractionStatus.PENDING
        interaction.error_code = error_code
        interaction.celery_task_id = RETRY_BACKOFF
        interaction.lock_expires_at = now + timedelta(seconds=retry_after_seconds)
        interaction.save(
            update_fields=[
                "status",
                "error_code",
                "celery_task_id",
                "lock_expires_at",
                "updated_at",
            ]
        )
    return True


def finish_interaction_failure(*, interaction, error_code: str, recovering: bool = False) -> ChatMessage | None:
    """Post the public error reply, or return None when the request was withdrawn or closed.

    Set recovering=True only while holding both locks on a row no worker owns.
    """
    now = timezone.now()
    with transaction.atomic():
        locked_trip = lock_trip_for_ai_chat_change(trip_id=interaction.trip_id)
        claim = None if recovering else interaction
        interaction = AIInteraction.objects.select_for_update().get(
            pk=interaction.pk,
            trip=locked_trip,
        )
        if interaction.response_message_id is not None:
            return interaction.response_message
        if _closed_or_withdrawn(interaction, claim=claim, now=now):
            return None
        # No reply will attach drafts a failed attempt left behind.
        AIActionDraft.objects.filter(interaction=interaction, response_message__isnull=True).delete()
        change_sequence = allocate_chat_change_sequence(locked_trip=locked_trip)
        message = ChatMessage.objects.create(
            trip=locked_trip,
            sender=None,
            sender_kind=ChatMessageSenderKind.AI,
            sender_display_name_snapshot="GoPlanAI",
            sender_identify_tag_snapshot=None,
            content=message_for_error_code(error_code),
            ai_status=ChatMessageAIStatus.ERROR,
            change_sequence=change_sequence,
        )
        interaction.response_message = message
        interaction.status = AIInteractionStatus.FAILED
        interaction.error_code = error_code
        interaction.completed_at = now
        interaction.lock_expires_at = now
        _clear_backoff(interaction)
        interaction.save()
        schedule_chat_message_push(message)
    return message
