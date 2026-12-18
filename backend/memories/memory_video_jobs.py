"""Queue publication, worker ownership and overdue recovery for memory videos."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from functools import partial
from itertools import islice

from django.conf import settings
from django.db import transaction
from django.db.models import Count, Min, Q
from django.utils import timezone

from memories.models import TripMemoryVideo, TripMemoryVideoStatus

logger = logging.getLogger(__name__)

MEMORY_RENDER_ENQUEUE_FAILED = "MEMORY_RENDER_ENQUEUE_FAILED"
MEMORY_RENDER_STALE = "MEMORY_RENDER_STALE"
MEMORY_RENDER_FAILED = "MEMORY_RENDER_FAILED"
MEMORY_SOURCE_UNAVAILABLE = "MEMORY_SOURCE_UNAVAILABLE"
MEMORY_STORAGE_ERROR = "MEMORY_STORAGE_ERROR"

_RENDER_ERROR_MESSAGES = {
    MEMORY_RENDER_ENQUEUE_FAILED: "We couldn't start the video. Try again later.",
    MEMORY_RENDER_STALE: "The video took too long to finish. Try again later.",
    MEMORY_SOURCE_UNAVAILABLE: "A photo or music track is unavailable. Try again later or choose different photos.",
    MEMORY_STORAGE_ERROR: "We couldn't save the video. Try again later.",
    MEMORY_RENDER_FAILED: "We couldn't create the video. Try again later.",
}


def memory_render_error_message(error_code: str) -> str:
    # Legacy messages can contain worker commands and private paths.
    return _RENDER_ERROR_MESSAGES.get(error_code, _RENDER_ERROR_MESSAGES[MEMORY_RENDER_FAILED])


class _RenderTaskProxy:
    def apply_async(self, *args, **kwargs):
        from memories.tasks import render_trip_memory_video_task as task

        return task.apply_async(*args, **kwargs)


render_trip_memory_video_task = _RenderTaskProxy()


def _setting(name: str, default: int) -> int:
    return int(getattr(settings, name, default))


def _max_render_recoveries() -> int:
    return _setting("TRIP_MEMORY_RENDER_MAX_RECOVERIES", 2)


def _render_task_time_limits(source_photo_count: int) -> dict[str, int]:
    soft_floor = _setting("TRIP_MEMORY_RENDER_SOFT_TIME_LIMIT_SECONDS", 600)
    hard_floor = _setting("TRIP_MEMORY_RENDER_TIME_LIMIT_SECONDS", 720)
    per_photo_budget = _setting("TRIP_MEMORY_RENDER_SECONDS_PER_PHOTO_BUDGET", 24)
    hard_grace = _setting("TRIP_MEMORY_RENDER_TIME_LIMIT_GRACE_SECONDS", 120)
    soft_time_limit = max(soft_floor, source_photo_count * per_photo_budget)
    time_limit = max(hard_floor, soft_time_limit + hard_grace)
    return {
        "soft_time_limit": soft_time_limit,
        "time_limit": time_limit,
    }


def _render_stale_minimum_seconds() -> int:
    return _setting("TRIP_MEMORY_RENDER_STALE_SECONDS", 15 * 60)


def _render_stale_at(started_at: datetime, source_photo_count: int) -> datetime:
    hard_limit = _render_task_time_limits(source_photo_count)["time_limit"]
    # Leave one scheduler interval for worker cleanup after the hard limit.
    return started_at + timedelta(seconds=max(_render_stale_minimum_seconds(), hard_limit + 60))


def enqueue_render_on_commit(memory: TripMemoryVideo) -> None:
    # Bind both values now, including when multiple recoveries share a transaction.
    transaction.on_commit(partial(
        _enqueue_trip_memory_render, str(memory.id), source_photo_count=memory.source_photo_count,
    ))


def _enqueue_trip_memory_render(memory_id: str, *, source_photo_count: int) -> None:
    try:
        async_result = render_trip_memory_video_task.apply_async(
            args=[str(memory_id)],
            queue=settings.TRIP_MEMORY_RENDER_QUEUE,
            **_render_task_time_limits(source_photo_count),
        )
    except Exception:
        logger.error("Failed to enqueue memory video render %s", memory_id)
        # A republished job may already be rendering from its first message.
        _mark_memory_render_failed(
            memory_id=memory_id,
            error_code=MEMORY_RENDER_ENQUEUE_FAILED,
            expected_status=TripMemoryVideoStatus.QUEUED,
        )
        return

    task_id = getattr(async_result, "id", None)
    if task_id:
        TripMemoryVideo.objects.filter(
            pk=memory_id,
            status=TripMemoryVideoStatus.QUEUED,
        ).update(
            celery_task_id=str(task_id),
            updated_at=timezone.now(),
        )


class MemoryVideoRenderActiveError(Exception):
    def __init__(self, retry_after_seconds: int) -> None:
        self.retry_after_seconds = max(1, retry_after_seconds)
        super().__init__("Memory video render is already active.")


def _claim_memory_for_render(memory_id: str) -> TripMemoryVideo | None:
    with transaction.atomic():
        memory = (
            TripMemoryVideo.objects
            .select_for_update()
            .filter(pk=memory_id)
            .first()
        )
        if memory is None:
            return None

        now = timezone.now()
        if memory.status == TripMemoryVideoStatus.RENDERING:
            if memory.render_started_at is not None:
                stale_at = _render_stale_at(memory.render_started_at, memory.source_photo_count)
                if now <= stale_at:
                    raise MemoryVideoRenderActiveError(int((stale_at - now).total_seconds()) + 1)
        elif memory.status != TripMemoryVideoStatus.QUEUED:
            return None

        memory.status = TripMemoryVideoStatus.RENDERING
        memory.render_started_at = now
        memory.render_finished_at = None
        memory.render_error_code = ""
        memory.render_error_message = ""
        memory.save(
            update_fields=[
                "status",
                "render_started_at",
                "render_finished_at",
                "render_error_code",
                "render_error_message",
                "updated_at",
            ]
        )
        return memory


def _mark_memory_render_failed(
    *,
    memory_id: str,
    error_code: str,
    expected_started_at=None,
    expected_status=None,
) -> None:
    now = timezone.now()
    queryset = TripMemoryVideo.objects.filter(pk=memory_id)
    if expected_status is not None:
        queryset = queryset.filter(status=expected_status)
    if expected_started_at is not None:
        queryset = queryset.filter(
            status=TripMemoryVideoStatus.RENDERING,
            render_started_at=expected_started_at,
        )
    queryset.update(
        status=TripMemoryVideoStatus.FAILED,
        render_finished_at=now,
        render_error_code=error_code,
        render_error_message=memory_render_error_message(error_code),
        updated_at=now,
    )


def _overdue_render_ids(now: datetime):
    candidates = (
        TripMemoryVideo.objects.filter(
            status=TripMemoryVideoStatus.RENDERING,
            render_started_at__lt=now - timedelta(seconds=_render_stale_minimum_seconds()),
        )
        .order_by("render_started_at", "created_at")
        .values_list("id", "render_started_at", "source_photo_count")
    )
    # Older, still-active large renders must not consume the recovery batch.
    return (
        memory_id
        for memory_id, started_at, count in candidates.iterator()
        if now > _render_stale_at(started_at, count)
    )


def _queued_stale_cutoff(now: datetime) -> datetime:
    return now - timedelta(seconds=_setting("TRIP_MEMORY_RENDER_QUEUED_STALE_SECONDS", 60 * 60))


def _lost_queued_render_ids(now: datetime):
    # updated_at moves when a task ID is stored after publishing, so it is the
    # time since the job was last handed to the broker.
    cutoff = _queued_stale_cutoff(now)
    return (
        TripMemoryVideo.objects.filter(status=TripMemoryVideoStatus.QUEUED, updated_at__lt=cutoff)
        .order_by("updated_at", "created_at")
        .values_list("id", flat=True)
    )


def memory_render_summary() -> dict[str, int | None]:
    now = timezone.now()
    status = TripMemoryVideoStatus
    queued = Q(status=status.QUEUED)
    counts = TripMemoryVideo.objects.exclude(status=status.READY).aggregate(
        queued=Count("pk", filter=queued),
        rendering=Count("pk", filter=Q(status=status.RENDERING)),
        failed=Count("pk", filter=Q(status=status.FAILED)),
        oldest=Min("updated_at", filter=queued),
    )
    oldest = counts.pop("oldest")
    return {
        **counts,
        "oldest_queued_seconds": max(0, int((now - oldest).total_seconds())) if oldest else None,
        "overdue": sum(1 for _ in _overdue_render_ids(now)) + _lost_queued_render_ids(now).count(),
    }


def recover_stale_memory_renders(*, limit: int = 25) -> dict[str, int]:
    now = timezone.now()
    candidate_ids = list(islice(_overdue_render_ids(now), limit))
    queued_ids = list(_lost_queued_render_ids(now)[: max(0, limit - len(candidate_ids))])

    requeued = 0
    failed = 0
    skipped = 0

    for memory_id in candidate_ids:
        with transaction.atomic():
            memory = (
                TripMemoryVideo.objects
                .select_for_update()
                .filter(pk=memory_id)
                .first()
            )
            if memory is None:
                skipped += 1
                continue
            if (
                memory.status != TripMemoryVideoStatus.RENDERING
                or memory.render_started_at is None
                or now <= _render_stale_at(memory.render_started_at, memory.source_photo_count)
            ):
                skipped += 1
                continue

            if memory.render_recovery_count >= _max_render_recoveries():
                memory.status = TripMemoryVideoStatus.FAILED
                memory.render_finished_at = timezone.now()
                memory.render_error_code = MEMORY_RENDER_STALE
                memory.render_error_message = memory_render_error_message(MEMORY_RENDER_STALE)
                memory.save(
                    update_fields=[
                        "status",
                        "render_finished_at",
                        "render_error_code",
                        "render_error_message",
                        "updated_at",
                    ]
                )
                failed += 1
                continue

            memory.status = TripMemoryVideoStatus.QUEUED
            memory.render_recovery_count += 1
            memory.render_started_at = None
            memory.render_finished_at = None
            memory.render_error_code = ""
            memory.render_error_message = ""
            memory.celery_task_id = ""
            memory.save(
                update_fields=[
                    "status",
                    "render_recovery_count",
                    "render_started_at",
                    "render_finished_at",
                    "render_error_code",
                    "render_error_message",
                    "celery_task_id",
                    "updated_at",
                ]
            )

            enqueue_render_on_commit(memory)
            requeued += 1

    cutoff = _queued_stale_cutoff(now)
    for memory_id in queued_ids:
        with transaction.atomic():
            memory = TripMemoryVideo.objects.select_for_update().filter(pk=memory_id).first()
            if memory is None or memory.status != TripMemoryVideoStatus.QUEUED or memory.updated_at >= cutoff:
                skipped += 1
                continue
            # A lost message counts as a recovery, so a broker that keeps losing
            # it ends in a failure instead of an endless republish loop.
            if memory.render_recovery_count >= _max_render_recoveries():
                memory.status = TripMemoryVideoStatus.FAILED
                memory.render_finished_at = timezone.now()
                memory.render_error_code = MEMORY_RENDER_STALE
                memory.render_error_message = memory_render_error_message(MEMORY_RENDER_STALE)
                memory.save(update_fields=[
                    "status", "render_finished_at", "render_error_code", "render_error_message", "updated_at",
                ])
                failed += 1
                continue
            memory.render_recovery_count += 1
            memory.celery_task_id = ""
            memory.save(update_fields=["render_recovery_count", "celery_task_id", "updated_at"])
            enqueue_render_on_commit(memory)
            requeued += 1

    return {"requeued": requeued, "failed": failed, "skipped": skipped}
