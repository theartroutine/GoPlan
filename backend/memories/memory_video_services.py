from __future__ import annotations

import logging
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

# Keep the existing service imports for Celery, recovery and health checks.
from memories.memory_video_jobs import (
    MEMORY_RENDER_ENQUEUE_FAILED as MEMORY_RENDER_ENQUEUE_FAILED,
    MEMORY_RENDER_STALE as MEMORY_RENDER_STALE,
    MemoryVideoRenderActiveError as MemoryVideoRenderActiveError,
    _claim_memory_for_render,
    _mark_memory_render_failed,
    enqueue_render_on_commit,
    memory_render_summary as memory_render_summary,
    recover_stale_memory_renders as recover_stale_memory_renders,
    render_trip_memory_video_task as render_trip_memory_video_task,
)
from memories.memory_video_rendering import (
    MemoryVideoAudioSourceUnavailable,
    render_memory_video,
)
from memories.memory_video_storage import (
    MemoryVideoRenderSourceError,
    MemoryVideoRenderStorageError,
    _delete_storage_file_best_effort,
    _finish_memory_render_success,
    _resolve_render_source_photos,
    _stage_render_source_photos,
)
from memories.models import (
    TripMemoryVideo,
    TripMemoryVideoSourceMode,
    TripMemoryVideoStatus,
    TripPhoto,
)
# Single source of truth for the music catalog. Re-exported here so existing
# callers (serializers, views) keep importing from this module.
from memories.music_catalog import (  # noqa: F401
    MemoryMusicTrack,
    get_memory_music_track,
    list_memory_music_tracks,
)
from memories.services import _get_active_membership, _setting
from trips.models import TripRole, TripStatus
from trips.services import TripTerminalError

logger = logging.getLogger(__name__)


MEMORY_RENDER_FAILED = "MEMORY_RENDER_FAILED"
MEMORY_SOURCE_UNAVAILABLE = "MEMORY_SOURCE_UNAVAILABLE"
MEMORY_STORAGE_ERROR = "MEMORY_STORAGE_ERROR"
MEMORY_RENDER_TRIP_LIMIT_REACHED = "MEMORY_RENDER_TRIP_LIMIT_REACHED"


class MemoryVideoServiceError(Exception):
    error_code = "MEMORY_VIDEO_ERROR"

    def __init__(self, error_code: str | None = None, detail: str | None = None) -> None:
        self.error_code = error_code or self.error_code
        self.detail = detail or "Memory video request failed."
        super().__init__(self.detail)


class MemoryVideoValidationError(MemoryVideoServiceError):
    error_code = "MEMORY_INVALID_REQUEST"


class MemoryVideoNotFoundError(MemoryVideoServiceError):
    error_code = "MEMORY_NOT_FOUND"


class MemoryVideoPermissionError(MemoryVideoServiceError):
    error_code = "MEMORY_FORBIDDEN"


class MemoryVideoDeleteBlockedError(MemoryVideoServiceError):
    error_code = "MEMORY_DELETE_BLOCKED"


class MemoryVideoNotReadyError(MemoryVideoServiceError):
    error_code = "MEMORY_NOT_READY"


@dataclass(frozen=True)
class MemoryVideoPrivateAsset:
    memory: TripMemoryVideo
    field_name: str

    @property
    def field(self):
        return getattr(self.memory, self.field_name)


@dataclass(frozen=True)
class MemoryVideoPublicAsset:
    memory: TripMemoryVideo
    field_name: str

    @property
    def field(self):
        return getattr(self.memory, self.field_name)


def _min_photos() -> int:
    return _setting("TRIP_MEMORY_MIN_PHOTOS", 5)


def _max_photos() -> int:
    return _setting("TRIP_MEMORY_MAX_PHOTOS", 50)


def _auto_pick_photos() -> int:
    return _setting("TRIP_MEMORY_AUTO_PICK_PHOTOS", 20)


def _max_active_per_user_per_trip() -> int:
    return _setting("TRIP_MEMORY_MAX_ACTIVE_PER_USER_PER_TRIP", 1)


def _max_active_per_trip() -> int:
    return _setting("TRIP_MEMORY_MAX_ACTIVE_PER_TRIP", 3)


def memory_photo_limits() -> dict[str, int]:
    return {
        "min": _min_photos(),
        "max": _max_photos(),
        "auto_pick": _auto_pick_photos(),
    }


def _select_random_music_key() -> str:
    tracks = list_memory_music_tracks()
    if not tracks:
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_MUSIC",
            "No memory music tracks are available.",
        )
    return secrets.choice(tracks).key


def _resolve_music_key() -> str:
    return _select_random_music_key()


def _assert_trip_accepts_memory_mutation(status: str) -> None:
    if status == TripStatus.CANCELLED:
        raise TripTerminalError("Cancelled trips cannot change memory videos.")


def _assert_active_memory_quota_available(*, trip_id, actor) -> None:
    active_statuses = [
        TripMemoryVideoStatus.QUEUED,
        TripMemoryVideoStatus.RENDERING,
    ]
    active_query = TripMemoryVideo.objects.filter(
        trip_id=trip_id,
        status__in=active_statuses,
    )

    if active_query.filter(created_by=actor).count() >= _max_active_per_user_per_trip():
        raise MemoryVideoValidationError(
            "MEMORY_RENDER_ALREADY_RUNNING",
            "Wait for your current memory video to finish before creating another.",
        )

    if active_query.count() >= _max_active_per_trip():
        raise MemoryVideoValidationError(
            MEMORY_RENDER_TRIP_LIMIT_REACHED,
            "This trip already has too many memory videos rendering.",
        )


def _get_memory_for_member(*, trip_id, memory_id, actor, for_update: bool = False):
    membership = _get_active_membership(trip_id, actor, for_update=for_update)
    queryset = TripMemoryVideo.objects.filter(pk=memory_id, trip_id=trip_id)
    if for_update:
        queryset = queryset.select_for_update()
    else:
        queryset = queryset.select_related("created_by")
    try:
        return membership, queryset.get()
    except TripMemoryVideo.DoesNotExist as exc:
        raise MemoryVideoNotFoundError("MEMORY_NOT_FOUND", "Memory video not found.") from exc


def _assert_can_manage(memory: TripMemoryVideo, membership) -> None:
    can_manage = (
        memory.created_by_id == membership.user_id
        or membership.role == TripRole.CAPTAIN
    )
    if not can_manage:
        raise MemoryVideoPermissionError(
            "MEMORY_FORBIDDEN",
            "You do not have permission to manage this memory video.",
        )


def _usable_trip_photos_queryset(trip_id):
    return (
        TripPhoto.objects
        .filter(trip_id=trip_id)
        .exclude(medium="")
        .order_by("created_at", "id")
    )


def _validate_photo_count(count: int) -> None:
    if count < _min_photos() or count > _max_photos():
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_PHOTO_SELECTION",
            f"Select between {_min_photos()} and {_max_photos()} usable photos.",
        )


def _resolve_manual_photos(*, trip_id, photo_ids: list) -> list[TripPhoto]:
    _validate_photo_count(len(photo_ids))
    normalized_ids = [str(photo_id) for photo_id in photo_ids]
    if len(normalized_ids) != len(set(normalized_ids)):
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_PHOTO_SELECTION",
            "Photo selection cannot contain duplicates.",
        )

    photos_by_id = {
        str(photo.id): photo
        for photo in _usable_trip_photos_queryset(trip_id).filter(id__in=photo_ids)
    }
    if len(photos_by_id) != len(normalized_ids):
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_PHOTO_SELECTION",
            "All selected photos must belong to this trip and have a usable medium asset.",
        )
    return [photos_by_id[photo_id] for photo_id in normalized_ids]


def select_auto_pick_photos(*, trip_id, actor) -> list[TripPhoto]:
    _get_active_membership(trip_id, actor)
    photos = list(_usable_trip_photos_queryset(trip_id))
    if len(photos) < _min_photos():
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_PHOTO_SELECTION",
            f"At least {_min_photos()} usable photos are required.",
        )

    target_count = min(_auto_pick_photos(), len(photos))
    if len(photos) <= target_count:
        return photos

    if target_count <= 1:
        return photos[:target_count]

    max_index = len(photos) - 1
    selected_indexes = [
        round(index * max_index / (target_count - 1))
        for index in range(target_count)
    ]
    return [photos[index] for index in selected_indexes]


def list_trip_memory_videos(*, trip_id, actor):
    _get_active_membership(trip_id, actor)
    return (
        TripMemoryVideo.objects
        .filter(trip_id=trip_id)
        .select_related("created_by")
        .order_by("-created_at", "-id")
    )


def list_trip_memory_video_statuses(*, trip_id, actor, memory_ids: list[str]):
    _get_active_membership(trip_id, actor)
    if not memory_ids:
        return TripMemoryVideo.objects.none()
    return (
        TripMemoryVideo.objects
        .filter(trip_id=trip_id, id__in=memory_ids)
        .select_related("created_by")
        .order_by("-created_at", "-id")
    )


def get_trip_memory_video(*, trip_id, memory_id, actor) -> TripMemoryVideo:
    _membership, memory = _get_memory_for_member(
        trip_id=trip_id,
        memory_id=memory_id,
        actor=actor,
    )
    return memory


def _get_private_memory_asset(
    *,
    trip_id,
    memory_id,
    actor,
    field_name: str,
) -> MemoryVideoPrivateAsset:
    _membership, memory = _get_memory_for_member(
        trip_id=trip_id,
        memory_id=memory_id,
        actor=actor,
    )
    if memory.status != TripMemoryVideoStatus.READY or not _memory_field_exists(
        memory, field_name
    ):
        raise MemoryVideoNotReadyError(
            "MEMORY_NOT_READY",
            "Memory video is not ready yet.",
        )
    return MemoryVideoPrivateAsset(memory=memory, field_name=field_name)


def _memory_field_exists(memory: TripMemoryVideo, field_name: str) -> bool:
    field = getattr(memory, field_name)
    if not field or not field.name:
        return False
    try:
        return field.storage.exists(field.name)
    except Exception:
        logger.warning(
            "Failed to check memory video public asset %s for %s",
            field_name,
            memory.id,
            exc_info=True,
        )
        return False


def memory_video_can_download(memory: TripMemoryVideo) -> bool:
    return (
        memory.status == TripMemoryVideoStatus.READY
        and _memory_field_exists(memory, "video_file")
    )


def _is_public_memory_viewable(memory: TripMemoryVideo) -> bool:
    return (
        memory.share_enabled
        and bool(memory.share_slug)
        and memory.status == TripMemoryVideoStatus.READY
        and _memory_field_exists(memory, "video_file")
        and _memory_field_exists(memory, "poster_file")
    )


def _assert_memory_shareable(memory: TripMemoryVideo) -> None:
    is_ready = (
        memory.status == TripMemoryVideoStatus.READY
        and _memory_field_exists(memory, "video_file")
        and _memory_field_exists(memory, "poster_file")
    )
    if not is_ready:
        raise MemoryVideoNotReadyError(
            "MEMORY_NOT_READY",
            "Memory video is not ready to share yet.",
        )


def get_public_memory_video(*, share_slug: str) -> TripMemoryVideo:
    try:
        memory = TripMemoryVideo.objects.get(share_slug=share_slug)
    except TripMemoryVideo.DoesNotExist as exc:
        raise MemoryVideoNotFoundError(
            "MEMORY_NOT_FOUND",
            "Memory video not found.",
        ) from exc

    if not _is_public_memory_viewable(memory):
        raise MemoryVideoNotFoundError(
            "MEMORY_NOT_FOUND",
            "Memory video not found.",
        )
    return memory


def _get_public_memory_asset(
    *,
    share_slug: str,
    field_name: str,
) -> MemoryVideoPublicAsset:
    memory = get_public_memory_video(share_slug=share_slug)
    return MemoryVideoPublicAsset(memory=memory, field_name=field_name)


def get_public_memory_video_file(*, share_slug: str) -> MemoryVideoPublicAsset:
    return _get_public_memory_asset(
        share_slug=share_slug,
        field_name="video_file",
    )


def get_public_memory_poster_file(*, share_slug: str) -> MemoryVideoPublicAsset:
    return _get_public_memory_asset(
        share_slug=share_slug,
        field_name="poster_file",
    )


def get_private_memory_video_file(*, trip_id, memory_id, actor) -> MemoryVideoPrivateAsset:
    return _get_private_memory_asset(
        trip_id=trip_id,
        memory_id=memory_id,
        actor=actor,
        field_name="video_file",
    )


def get_private_memory_download_file(*, trip_id, memory_id, actor) -> MemoryVideoPrivateAsset:
    return get_private_memory_video_file(
        trip_id=trip_id,
        memory_id=memory_id,
        actor=actor,
    )


def get_private_memory_poster_file(*, trip_id, memory_id, actor) -> MemoryVideoPrivateAsset:
    return _get_private_memory_asset(
        trip_id=trip_id,
        memory_id=memory_id,
        actor=actor,
        field_name="poster_file",
    )


def create_trip_memory_video(
    *,
    trip_id,
    actor,
    title: str,
    source_mode: str,
    photo_ids: list,
) -> TripMemoryVideo:
    membership = _get_active_membership(trip_id, actor)
    trip = membership.trip
    _assert_trip_accepts_memory_mutation(trip.status)
    resolved_music_key = _resolve_music_key()

    if source_mode == TripMemoryVideoSourceMode.MANUAL:
        selected_photos = _resolve_manual_photos(trip_id=trip_id, photo_ids=photo_ids)
    elif source_mode == TripMemoryVideoSourceMode.AUTO:
        selected_photos = select_auto_pick_photos(trip_id=trip_id, actor=actor)
    else:
        raise MemoryVideoValidationError(
            "MEMORY_INVALID_SOURCE_MODE",
            "Select a valid memory video source mode.",
        )

    source_photo_ids = [str(photo.id) for photo in selected_photos]
    with transaction.atomic():
        locked_membership = _get_active_membership(trip_id, actor, for_update=True)
        _assert_trip_accepts_memory_mutation(locked_membership.trip.status)
        _assert_active_memory_quota_available(trip_id=trip_id, actor=actor)
        memory = TripMemoryVideo.objects.create(
            trip=locked_membership.trip,
            created_by=actor,
            created_by_display_name_snapshot=actor.display_name,
            created_by_identify_tag_snapshot=actor.identify_tag,
            title=title,
            status=TripMemoryVideoStatus.QUEUED,
            source_mode=source_mode,
            source_photo_ids=source_photo_ids,
            source_photo_count=len(source_photo_ids),
            music_key=resolved_music_key,
        )
        enqueue_render_on_commit(memory)
    memory.refresh_from_db()
    return memory


def render_trip_memory_video(memory_id: str) -> None:
    memory = _claim_memory_for_render(memory_id)
    if memory is None:
        return

    expected_started_at = memory.render_started_at
    photo_count = memory.source_photo_count
    render_log_status = "unknown"
    started_monotonic = time.monotonic()
    try:
        source_photos = _resolve_render_source_photos(memory)
        with TemporaryDirectory() as tempdir:
            temp_path = Path(tempdir)
            staged_source_paths = _stage_render_source_photos(
                photos=source_photos,
                directory=temp_path,
            )
            output_video_path = temp_path / "video.mp4"
            output_poster_path = temp_path / "poster.webp"
            render_result = render_memory_video(
                source_image_paths=staged_source_paths,
                output_video_path=output_video_path,
                output_poster_path=output_poster_path,
                music_key=memory.music_key,
            )
            _finish_memory_render_success(
                memory=memory,
                video_path=output_video_path,
                poster_path=output_poster_path,
                duration_seconds=render_result.duration_seconds,
            )
            render_log_status = TripMemoryVideoStatus.READY
    except (MemoryVideoRenderSourceError, MemoryVideoAudioSourceUnavailable) as exc:
        render_log_status = MEMORY_SOURCE_UNAVAILABLE
        _mark_memory_render_failed(
            memory_id=memory_id,
            error_code=MEMORY_SOURCE_UNAVAILABLE,
            message=str(exc) or "A source asset is unavailable.",
            expected_started_at=expected_started_at,
        )
    except MemoryVideoRenderStorageError as exc:
        render_log_status = MEMORY_STORAGE_ERROR
        logger.exception("Memory video storage failed for %s", memory_id)
        _mark_memory_render_failed(
            memory_id=memory_id,
            error_code=MEMORY_STORAGE_ERROR,
            message=str(exc) or "Rendered memory video could not be stored.",
            expected_started_at=expected_started_at,
        )
    except Exception as exc:
        render_log_status = MEMORY_RENDER_FAILED
        logger.exception("Memory video render failed for %s", memory_id)
        _mark_memory_render_failed(
            memory_id=memory_id,
            error_code=MEMORY_RENDER_FAILED,
            message=str(exc) or "Memory video render failed.",
            expected_started_at=expected_started_at,
        )
    finally:
        elapsed_seconds = time.monotonic() - started_monotonic
        logger.info(
            "Memory video render finished for %s with status=%s photo_count=%s elapsed_seconds=%.2f",
            memory_id,
            render_log_status,
            photo_count,
            elapsed_seconds,
        )


def update_trip_memory_video(*, trip_id, memory_id, actor, title: str) -> TripMemoryVideo:
    with transaction.atomic():
        membership, memory = _get_memory_for_member(
            trip_id=trip_id,
            memory_id=memory_id,
            actor=actor,
            for_update=True,
        )
        _assert_trip_accepts_memory_mutation(membership.trip.status)
        _assert_can_manage(memory, membership)
        memory.title = title
        memory.save(update_fields=["title", "updated_at"])
        return memory


def delete_trip_memory_video(*, trip_id, memory_id, actor) -> None:
    with transaction.atomic():
        membership, memory = _get_memory_for_member(
            trip_id=trip_id,
            memory_id=memory_id,
            actor=actor,
            for_update=True,
        )
        _assert_trip_accepts_memory_mutation(membership.trip.status)
        _assert_can_manage(memory, membership)
        if memory.status in {TripMemoryVideoStatus.QUEUED, TripMemoryVideoStatus.RENDERING}:
            raise MemoryVideoDeleteBlockedError(
                "MEMORY_DELETE_BLOCKED",
                "Memory video cannot be deleted while it is queued or rendering.",
            )

        video_name = memory.video_file.name
        poster_name = memory.poster_file.name
        memory.delete()

    _delete_storage_file_best_effort(video_name)
    _delete_storage_file_best_effort(poster_name)


def _generate_share_slug() -> str:
    return secrets.token_urlsafe(48)[:64]


def _generate_unique_share_slug() -> str:
    for _attempt in range(5):
        slug = _generate_share_slug()
        if not TripMemoryVideo.objects.filter(share_slug=slug).exists():
            return slug
    raise MemoryVideoServiceError(
        "MEMORY_SHARE_UNAVAILABLE",
        "Could not create a share link right now.",
    )


def build_memory_share_url(*, public_base_url: str, slug: str | None) -> str | None:
    if not slug:
        return None
    return f"{public_base_url.rstrip('/')}/share/memories/{slug}"


def enable_memory_share_link(*, trip_id, memory_id, actor, public_base_url: str) -> tuple[TripMemoryVideo, str]:
    with transaction.atomic():
        membership, memory = _get_memory_for_member(
            trip_id=trip_id,
            memory_id=memory_id,
            actor=actor,
            for_update=True,
        )
        _assert_trip_accepts_memory_mutation(membership.trip.status)
        _assert_can_manage(memory, membership)
        _assert_memory_shareable(memory)

        if not memory.share_slug:
            for _attempt in range(5):
                memory.share_slug = _generate_unique_share_slug()
                memory.share_enabled = True
                memory.share_created_at = timezone.now()
                try:
                    with transaction.atomic():
                        memory.save(
                            update_fields=[
                                "share_enabled",
                                "share_slug",
                                "share_created_at",
                                "updated_at",
                            ]
                        )
                    break
                except IntegrityError:
                    memory.share_slug = None
            else:
                raise MemoryVideoServiceError(
                    "MEMORY_SHARE_UNAVAILABLE",
                    "Could not create a share link right now.",
                )
        else:
            memory.share_enabled = True
            if memory.share_created_at is None:
                memory.share_created_at = timezone.now()
            memory.save(update_fields=["share_enabled", "share_created_at", "updated_at"])

    url = build_memory_share_url(public_base_url=public_base_url, slug=memory.share_slug)
    return memory, url or ""


def disable_memory_share_link(*, trip_id, memory_id, actor) -> TripMemoryVideo:
    with transaction.atomic():
        membership, memory = _get_memory_for_member(
            trip_id=trip_id,
            memory_id=memory_id,
            actor=actor,
            for_update=True,
        )
        # Stopping a public link stays allowed on cancelled trips so privacy
        # can always be restored; re-enabling remains blocked.
        _assert_can_manage(memory, membership)
        memory.share_enabled = False
        memory.share_slug = None
        memory.share_created_at = None
        memory.save(
            update_fields=[
                "share_enabled",
                "share_slug",
                "share_created_at",
                "updated_at",
            ]
        )
        return memory


def revoke_departing_memory_shares(membership) -> None:
    # The caller holds the trip lock, which share-link changes also take first.
    TripMemoryVideo.objects.filter(
        trip_id=membership.trip_id,
        created_by_id=membership.user_id,
    ).filter(
        Q(share_enabled=True) | Q(share_slug__isnull=False)
    ).update(
        share_enabled=False,
        share_slug=None,
        share_created_at=None,
        updated_at=timezone.now(),
    )
