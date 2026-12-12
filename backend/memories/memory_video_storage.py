"""Stage source photos and publish only the current render attempt's files."""

from __future__ import annotations

import logging
import secrets
from pathlib import Path

from django.core.files import File
from django.core.files.storage import default_storage
from django.db import transaction
from django.utils import timezone

from memories.models import TripMemoryVideo, TripMemoryVideoStatus, TripPhoto

logger = logging.getLogger(__name__)


class MemoryVideoRenderSourceError(Exception):
    pass


class MemoryVideoRenderStorageError(Exception):
    pass


def _delete_storage_file_best_effort(name: str) -> None:
    if not name:
        return
    try:
        default_storage.delete(name)
    except Exception:
        logger.warning("Failed to clean up memory video storage file %s", name, exc_info=True)


def _resolve_render_source_photos(memory: TripMemoryVideo) -> list[TripPhoto]:
    source_photo_ids = [str(photo_id) for photo_id in memory.source_photo_ids]
    if not source_photo_ids:
        raise MemoryVideoRenderSourceError("No source photos are available.")

    photos_by_id = {
        str(photo.id): photo
        for photo in (
            TripPhoto.objects
            .filter(trip_id=memory.trip_id, id__in=source_photo_ids)
            .exclude(medium="")
        )
    }
    if len(photos_by_id) != len(source_photo_ids):
        raise MemoryVideoRenderSourceError("One or more source photos are unavailable.")
    return [photos_by_id[photo_id] for photo_id in source_photo_ids]


def _copy_storage_file_to_path(storage_name: str, destination: Path) -> None:
    try:
        if not default_storage.exists(storage_name):
            raise MemoryVideoRenderSourceError("A source photo file is missing.")
        with default_storage.open(storage_name, "rb") as source, destination.open("wb") as target:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                target.write(chunk)
    except MemoryVideoRenderSourceError:
        raise
    except Exception as exc:
        raise MemoryVideoRenderSourceError("A source photo file could not be read.") from exc


def _stage_render_source_photos(*, photos: list[TripPhoto], directory: Path) -> list[Path]:
    staged_paths: list[Path] = []
    for index, photo in enumerate(photos):
        medium_name = photo.medium.name
        if not medium_name:
            raise MemoryVideoRenderSourceError("A source photo file is missing.")
        suffix = Path(medium_name).suffix or ".img"
        staged_path = directory / f"source-{index:04d}{suffix}"
        _copy_storage_file_to_path(medium_name, staged_path)
        staged_paths.append(staged_path)
    return staged_paths


def _memory_video_render_attempt_storage_name(
    memory: TripMemoryVideo,
    attempt_key: str,
    filename: str,
) -> str:
    return f"trip-memory-videos/{memory.id}/r/{attempt_key}/{filename}"


def _save_file_to_storage(*, source_path: Path, storage_name: str) -> str:
    try:
        with source_path.open("rb") as source:
            return default_storage.save(storage_name, File(source))
    except Exception as exc:
        raise MemoryVideoRenderStorageError("Rendered memory video could not be stored.") from exc


def _finish_memory_render_success(
    *,
    memory: TripMemoryVideo,
    video_path: Path,
    poster_path: Path,
    duration_seconds: int,
) -> None:
    saved_video_name = ""
    saved_poster_name = ""
    try:
        attempt_key = secrets.token_urlsafe(12)
        saved_video_name = _save_file_to_storage(
            source_path=video_path,
            storage_name=_memory_video_render_attempt_storage_name(
                memory,
                attempt_key,
                "video.mp4",
            ),
        )
        saved_poster_name = _save_file_to_storage(
            source_path=poster_path,
            storage_name=_memory_video_render_attempt_storage_name(
                memory,
                attempt_key,
                "poster.webp",
            ),
        )
        now = timezone.now()
        with transaction.atomic():
            updated = TripMemoryVideo.objects.filter(
                pk=memory.id,
                status=TripMemoryVideoStatus.RENDERING,
                render_started_at=memory.render_started_at,
            ).update(
                video_file=saved_video_name,
                poster_file=saved_poster_name,
                duration_seconds=duration_seconds,
                status=TripMemoryVideoStatus.READY,
                render_finished_at=now,
                render_error_code="",
                render_error_message="",
                updated_at=now,
            )
        if not updated:
            _delete_storage_file_best_effort(saved_video_name)
            _delete_storage_file_best_effort(saved_poster_name)
    except Exception as exc:
        _delete_storage_file_best_effort(saved_video_name)
        _delete_storage_file_best_effort(saved_poster_name)
        if isinstance(exc, MemoryVideoRenderStorageError):
            raise
        raise MemoryVideoRenderStorageError("Rendered memory video could not be stored.") from exc
