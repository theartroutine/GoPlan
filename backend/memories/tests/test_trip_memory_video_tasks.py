from __future__ import annotations

import subprocess
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import call, patch

from celery.exceptions import Retry
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.test import TestCase, override_settings
from django.utils import timezone

from memories.memory_video_jobs import _enqueue_trip_memory_render, memory_render_summary
from memories.memory_video_services import (
    MemoryVideoRenderActiveError,
    _claim_memory_for_render,
    _finish_memory_render_success,
    _mark_memory_render_failed,
    create_trip_memory_video,
    recover_stale_memory_renders,
)
from memories.models import (
    TripMemoryVideo,
    TripMemoryVideoSourceMode,
    TripMemoryVideoStatus,
    TripPhoto,
)
from test_helpers import create_completed_user
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus

MUSIC_KEY = "life-of-riley"


def _make_trip(captain, *, name="Memory Render Trip") -> Trip:
    trip = Trip.objects.create(
        created_by=captain,
        name=name,
        destination="Da Nang",
        start_date="2026-06-01",
        end_date="2026-06-05",
        status=TripStatus.PLANNING,
    )
    TripMember.objects.create(
        trip=trip,
        user=captain,
        role=TripRole.CAPTAIN,
        status=MemberStatus.ACTIVE,
    )
    return trip


def _make_photo(
    trip: Trip,
    uploader,
    *,
    index: int,
    save_medium: bool = True,
) -> TripPhoto:
    medium_name = f"trip-photos/{trip.id}/render-{index}-medium.webp"
    if save_medium:
        default_storage.save(medium_name, ContentFile(f"image-{index}".encode()))
    return TripPhoto.objects.create(
        trip=trip,
        uploaded_by=uploader,
        original_filename=f"render-{index}.jpg",
        original_width=1200,
        original_height=900,
        thumbnail=f"trip-photos/{trip.id}/render-{index}-thumb.webp",
        medium=medium_name,
        thumbnail_width=480,
        thumbnail_height=360,
        medium_width=1200,
        medium_height=900,
    )


@override_settings(
    TRIP_MEMORY_MIN_PHOTOS=2,
    TRIP_MEMORY_MAX_PHOTOS=10,
    TRIP_MEMORY_AUTO_PICK_PHOTOS=5,
    TRIP_MEMORY_RENDER_QUEUE="memory_render",
)
class TripMemoryVideoTaskTests(TestCase):
    def setUp(self) -> None:
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(MEDIA_ROOT=self.tempdir.name)
        self.override.enable()
        self.captain = create_completed_user("render-cap@example.com", "rendercap", "RCP001")
        self.trip = _make_trip(self.captain)

    def tearDown(self) -> None:
        self.override.disable()
        self.tempdir.cleanup()

    def _photos(self, count: int, *, save_medium: bool = True) -> list[TripPhoto]:
        return [
            _make_photo(self.trip, self.captain, index=index, save_medium=save_medium)
            for index in range(count)
        ]

    def _memory(self, photos: list[TripPhoto], *, status=TripMemoryVideoStatus.QUEUED) -> TripMemoryVideo:
        return TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=self.captain,
            status=status,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            source_photo_ids=[str(photo.id) for photo in photos],
            source_photo_count=len(photos),
            music_key=MUSIC_KEY,
        )

    def _rendering_memory(self, photos: list[TripPhoto], started_at: datetime) -> TripMemoryVideo:
        memory = self._memory(photos, status=TripMemoryVideoStatus.RENDERING)
        memory.render_started_at = started_at
        memory.save(update_fields=["render_started_at"])
        return memory

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_rollback_does_not_publish_created_or_recovered_jobs(self, apply_async):
        photos = self._photos(2)
        with self.captureOnCommitCallbacks(execute=True):
            with transaction.atomic():
                create_trip_memory_video(
                    trip_id=self.trip.id, actor=self.captain, title="Rollback",
                    source_mode=TripMemoryVideoSourceMode.MANUAL, photo_ids=[p.pk for p in photos],
                )
                self._rendering_memory(photos, timezone.now() - timezone.timedelta(hours=1))
                self.assertEqual(recover_stale_memory_renders()["requeued"], 1)
                transaction.set_rollback(True)
        apply_async.assert_not_called()
        self.assertFalse(TripMemoryVideo.objects.filter(trip=self.trip).exists())

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_recovery_binds_each_job_and_its_time_limits_before_commit(self, apply_async):
        photos = self._photos(50)
        now = timezone.now()
        small = self._rendering_memory(photos[:2], now - timezone.timedelta(hours=2))
        large = self._rendering_memory(photos, now - timezone.timedelta(hours=1))
        apply_async.side_effect = [SimpleNamespace(id="small"), SimpleNamespace(id="large")]
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(recover_stale_memory_renders()["requeued"], 2)
            apply_async.assert_not_called()
        self.assertEqual(apply_async.call_args_list, [
            call(args=[str(small.pk)], queue="memory_render", soft_time_limit=600, time_limit=720),
            call(args=[str(large.pk)], queue="memory_render", soft_time_limit=1200, time_limit=1320),
        ])
        small.refresh_from_db()
        large.refresh_from_db()
        self.assertEqual((small.celery_task_id, large.celery_task_id), ("small", "large"))

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_create_memory_enqueues_render_task_and_stores_celery_task_id(self, apply_async):
        apply_async.return_value = SimpleNamespace(id="memory-task-123")
        photos = self._photos(2)

        with self.captureOnCommitCallbacks(execute=True):
            memory = create_trip_memory_video(
                trip_id=self.trip.id,
                actor=self.captain,
                title="Render me",
                source_mode=TripMemoryVideoSourceMode.MANUAL,
                photo_ids=[photo.id for photo in photos],
            )

        apply_async.assert_called_once_with(
            args=[str(memory.id)],
            queue="memory_render",
            soft_time_limit=600,
            time_limit=720,
        )
        memory.refresh_from_db()
        self.assertEqual(memory.celery_task_id, "memory-task-123")

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_create_large_memory_enqueues_render_task_with_scaled_time_limits(self, apply_async):
        apply_async.return_value = SimpleNamespace(id="memory-task-large")
        photos = self._photos(50)

        with self.settings(TRIP_MEMORY_MAX_PHOTOS=50):
            with self.captureOnCommitCallbacks(execute=True):
                memory = create_trip_memory_video(
                    trip_id=self.trip.id,
                    actor=self.captain,
                    title="Large render",
                    source_mode=TripMemoryVideoSourceMode.MANUAL,
                    photo_ids=[photo.id for photo in photos],
                )

        apply_async.assert_called_once_with(
            args=[str(memory.id)],
            queue="memory_render",
            soft_time_limit=1200,
            time_limit=1320,
        )

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_create_memory_marks_failed_when_enqueue_raises(self, apply_async):
        apply_async.side_effect = RuntimeError("broker unavailable")
        photos = self._photos(2)

        with self.assertLogs("memories", level="ERROR") as captured, self.captureOnCommitCallbacks(execute=True):
            memory = create_trip_memory_video(
                trip_id=self.trip.id,
                actor=self.captain,
                title="No task",
                source_mode=TripMemoryVideoSourceMode.MANUAL,
                photo_ids=[photo.id for photo in photos],
            )

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
        self.assertEqual(memory.render_error_code, "MEMORY_RENDER_ENQUEUE_FAILED")
        self.assertEqual(memory.render_error_message, "We couldn't start the video. Try again later.")
        self.assertNotIn("broker unavailable", "\n".join(captured.output))
        self.assertEqual(memory.celery_task_id, "")

    @patch("memories.memory_video_services.render_memory_video")
    def test_render_task_moves_queued_memory_to_ready(self, render_memory_video):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        memory = self._memory(photos)

        def fake_render(*, output_video_path, output_poster_path, **kwargs):
            rendering_memory = TripMemoryVideo.objects.get(pk=memory.id)
            self.assertEqual(rendering_memory.status, TripMemoryVideoStatus.RENDERING)
            self.assertIsNotNone(rendering_memory.render_started_at)
            Path(output_video_path).write_bytes(b"video")
            Path(output_poster_path).write_bytes(b"poster")
            return SimpleNamespace(duration_seconds=6)

        render_memory_video.side_effect = fake_render

        render_trip_memory_video_task(str(memory.id))

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.READY)
        self.assertEqual(memory.duration_seconds, 6)
        self.assertLessEqual(len(memory.video_file.name), 100)
        self.assertLessEqual(len(memory.poster_file.name), 100)
        self.assertEqual(memory.render_error_code, "")
        self.assertEqual(memory.render_error_message, "")
        self.assertIn(f"{memory.id}/r/", memory.video_file.name)
        self.assertIn(f"{memory.id}/r/", memory.poster_file.name)
        self.assertTrue(memory.video_file.name.endswith("/video.mp4"))
        self.assertTrue(memory.poster_file.name.endswith("/poster.webp"))
        self.assertTrue(default_storage.exists(memory.video_file.name))
        self.assertTrue(default_storage.exists(memory.poster_file.name))
        self.assertIsNotNone(memory.render_finished_at)

    @patch("memories.memory_video_services.render_memory_video")
    def test_render_task_reclaims_stale_rendering_memory(self, render_memory_video):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        memory = self._memory(photos, status=TripMemoryVideoStatus.RENDERING)
        stale_started_at = timezone.now() - timezone.timedelta(minutes=20)
        memory.render_started_at = stale_started_at
        memory.save(update_fields=["render_started_at", "updated_at"])

        def fake_render(*, output_video_path, output_poster_path, **kwargs):
            rendering_memory = TripMemoryVideo.objects.get(pk=memory.id)
            self.assertEqual(rendering_memory.status, TripMemoryVideoStatus.RENDERING)
            self.assertGreater(rendering_memory.render_started_at, stale_started_at)
            Path(output_video_path).write_bytes(b"video")
            Path(output_poster_path).write_bytes(b"poster")
            return SimpleNamespace(duration_seconds=6)

        render_memory_video.side_effect = fake_render

        with self.settings(TRIP_MEMORY_RENDER_STALE_SECONDS=900):
            render_trip_memory_video_task(str(memory.id))

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.READY)
        self.assertEqual(memory.duration_seconds, 6)

    @patch("memories.memory_video_services.render_memory_video")
    def test_failed_poster_save_cleans_only_the_partial_output_and_staged_sources(self, render):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        memory = self._memory(photos[::-1])
        staged = []
        real_save = default_storage.save
        stored = []

        def render_files(*, source_image_paths, output_video_path, output_poster_path, **kwargs):
            staged.extend(path.read_bytes() for path in source_image_paths)
            output_video_path.write_bytes(b"video")
            output_poster_path.write_bytes(b"poster")
            return SimpleNamespace(duration_seconds=6)

        def save(name, content):
            if name.endswith("/poster.webp"):
                raise OSError("Poster unavailable")
            stored.append(real_save(name, content))
            return stored[-1]

        render.side_effect = render_files
        with patch.object(default_storage, "save", side_effect=save), self.assertLogs("memories") as captured:
            render_trip_memory_video_task(str(memory.id))
        self.assertNotIn("Poster unavailable", "\n".join(captured.output))
        memory.refresh_from_db()
        self.assertEqual(staged, [b"image-1", b"image-0"])
        self.assertTrue(all(not path.exists() for path in render.call_args.kwargs["source_image_paths"]))
        self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
        self.assertEqual(memory.render_error_code, "MEMORY_STORAGE_ERROR")
        self.assertEqual(memory.render_error_message, "We couldn't save the video. Try again later.")
        self.assertEqual(len(stored), 1)
        self.assertFalse(default_storage.exists(stored[0]))
        self.assertTrue(all(default_storage.exists(photo.medium.name) for photo in photos))

    def test_failed_cleanup_keeps_storage_details_out_of_logs(self):
        from memories.memory_video_storage import _delete_storage_file_best_effort

        with patch.object(default_storage, "delete", side_effect=OSError("private-diagnostic")):
            with self.assertLogs("memories", level="WARNING") as captured:
                _delete_storage_file_best_effort("private-file")
        self.assertNotIn("private-", "\n".join(captured.output))

    def test_losing_stale_render_attempt_does_not_delete_winning_files(self):
        photos = self._photos(2)
        memory = self._memory(photos, status=TripMemoryVideoStatus.RENDERING)
        old_started_at = timezone.now() - timezone.timedelta(minutes=20)
        new_started_at = timezone.now()
        memory.render_started_at = old_started_at
        memory.save(update_fields=["render_started_at", "updated_at"])
        stale_memory = TripMemoryVideo.objects.get(pk=memory.id)

        TripMemoryVideo.objects.filter(pk=memory.id).update(
            render_started_at=new_started_at,
            updated_at=timezone.now(),
        )
        winning_memory = TripMemoryVideo.objects.get(pk=memory.id)

        with TemporaryDirectory() as tempdir:
            temp_path = Path(tempdir)
            winning_video = temp_path / "winning.mp4"
            winning_poster = temp_path / "winning.webp"
            stale_video = temp_path / "stale.mp4"
            stale_poster = temp_path / "stale.webp"
            winning_video.write_bytes(b"winning-video")
            winning_poster.write_bytes(b"winning-poster")
            stale_video.write_bytes(b"stale-video")
            stale_poster.write_bytes(b"stale-poster")

            _finish_memory_render_success(
                memory=winning_memory,
                video_path=winning_video,
                poster_path=winning_poster,
                duration_seconds=6,
            )
            memory.refresh_from_db()
            winning_video_name = memory.video_file.name
            winning_poster_name = memory.poster_file.name

            _finish_memory_render_success(
                memory=stale_memory,
                video_path=stale_video,
                poster_path=stale_poster,
                duration_seconds=999,
            )

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.READY)
        self.assertEqual(memory.duration_seconds, 6)
        self.assertEqual(memory.video_file.name, winning_video_name)
        self.assertEqual(memory.poster_file.name, winning_poster_name)
        self.assertTrue(default_storage.exists(winning_video_name))
        self.assertTrue(default_storage.exists(winning_poster_name))

    @patch("memories.memory_video_services.render_memory_video")
    def test_duplicate_delivery_retries_just_after_the_render_deadline(self, render_memory_video):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(50)
        started_at = timezone.now()
        for count, age, countdown in [
            (2, 1, 900),
            (2, 900, 1),
            (50, 960, 421),
            (50, 1320, 61),
            (50, 1380, 1),
        ]:
            with self.subTest(count=count, age=age):
                memory = self._rendering_memory(photos[:count], started_at)
                now = started_at + timezone.timedelta(seconds=age)
                with (
                    patch.object(timezone, "now", return_value=now),
                    patch.object(render_trip_memory_video_task, "retry", side_effect=Retry()) as retry,
                    self.assertRaises(Retry),
                ):
                    render_trip_memory_video_task(str(memory.id))

                retry.assert_called_once()
                self.assertEqual(retry.call_args.kwargs["countdown"], countdown)
                self.assertEqual(retry.call_args.kwargs["max_retries"], 3)
                render_memory_video.assert_not_called()
                memory.refresh_from_db()
                self.assertEqual(memory.status, TripMemoryVideoStatus.RENDERING)
                self.assertEqual(memory.render_started_at, started_at)

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_recovery_waits_until_after_large_render_deadline(self, apply_async):
        started_at = timezone.now()
        memory = self._rendering_memory(self._photos(50), started_at)

        for age in (960, 1320, 1380):
            now = started_at + timezone.timedelta(seconds=age)
            with patch.object(timezone, "now", return_value=now), self.captureOnCommitCallbacks(execute=True):
                self.assertEqual(recover_stale_memory_renders(), {"requeued": 0, "failed": 0, "skipped": 0})
        apply_async.assert_not_called()
        memory.refresh_from_db()
        self.assertEqual(memory.render_started_at, started_at)
        self.assertEqual(memory.render_recovery_count, 0)

        overdue = started_at + timezone.timedelta(seconds=1380, microseconds=1)
        with patch.object(timezone, "now", return_value=overdue), self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(recover_stale_memory_renders()["requeued"], 1)
        apply_async.assert_called_once_with(
            args=[str(memory.id)], queue="memory_render", soft_time_limit=1200, time_limit=1320,
        )
        memory.refresh_from_db()
        self.assertEqual(memory.render_recovery_count, 1)
        self.assertEqual(memory.status, TripMemoryVideoStatus.QUEUED)

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_healthy_large_renders_do_not_consume_recovery_limit(self, apply_async):
        photos = self._photos(50)
        now = timezone.now()
        self._rendering_memory(photos, now - timezone.timedelta(seconds=1200))
        self._rendering_memory(photos, now - timezone.timedelta(seconds=1000))
        oldest_stale = self._rendering_memory(photos[:2], now - timezone.timedelta(seconds=902))
        self._rendering_memory(photos[:2], now - timezone.timedelta(seconds=901))

        with patch.object(timezone, "now", return_value=now), self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(recover_stale_memory_renders(limit=1)["requeued"], 1)
        apply_async.assert_called_once_with(
            args=[str(oldest_stale.id)], queue="memory_render", soft_time_limit=600, time_limit=720,
        )

    @override_settings(TRIP_MEMORY_RENDER_STALE_SECONDS=1500)
    def test_reclaim_respects_configured_minimum_and_ignores_late_failure(self):
        started_at = timezone.now()
        memory = self._rendering_memory(self._photos(50), started_at)

        with patch.object(timezone, "now", return_value=started_at + timezone.timedelta(seconds=1500)):
            self.assertEqual(recover_stale_memory_renders()["requeued"], 0)
            with self.assertRaises(MemoryVideoRenderActiveError) as active:
                _claim_memory_for_render(str(memory.id))
            self.assertEqual(active.exception.retry_after_seconds, 1)
        overdue = started_at + timezone.timedelta(seconds=1501)
        with patch.object(timezone, "now", return_value=overdue):
            self.assertEqual(_claim_memory_for_render(str(memory.id)).render_started_at, overdue)
        _mark_memory_render_failed(
            memory_id=str(memory.id), expected_started_at=started_at, error_code="OLD",
        )
        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.RENDERING)
        self.assertEqual(memory.render_started_at, overdue)

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_recover_stale_rendering_memory_requeues_and_increments_recovery_count(
        self,
        apply_async,
    ):
        apply_async.return_value = SimpleNamespace(id="memory-recovery-task")
        photos = self._photos(2)
        memory = self._memory(photos, status=TripMemoryVideoStatus.RENDERING)
        memory.render_started_at = timezone.now() - timezone.timedelta(minutes=20)
        memory.render_error_code = "OLD_ERROR"
        memory.render_error_message = "old error"
        memory.save(
            update_fields=[
                "render_started_at",
                "render_error_code",
                "render_error_message",
                "updated_at",
            ]
        )

        with (
            self.settings(TRIP_MEMORY_RENDER_STALE_SECONDS=900),
            self.captureOnCommitCallbacks(execute=True),
        ):
            result = recover_stale_memory_renders(limit=25)

        self.assertEqual(result, {"requeued": 1, "failed": 0, "skipped": 0})
        apply_async.assert_called_once_with(
            args=[str(memory.id)],
            queue="memory_render",
            soft_time_limit=600,
            time_limit=720,
        )
        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.QUEUED)
        self.assertEqual(memory.render_recovery_count, 1)
        self.assertIsNone(memory.render_started_at)
        self.assertIsNone(memory.render_finished_at)
        self.assertEqual(memory.render_error_code, "")
        self.assertEqual(memory.render_error_message, "")
        self.assertEqual(memory.celery_task_id, "memory-recovery-task")

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_failed_republish_keeps_a_render_that_already_started(self, apply_async):
        apply_async.side_effect = RuntimeError("broker down")
        memory = self._memory(self._photos(2), status=TripMemoryVideoStatus.RENDERING)

        _enqueue_trip_memory_render(str(memory.id), source_photo_count=2)

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.RENDERING)
        queued = self._memory(self._photos(2))
        _enqueue_trip_memory_render(str(queued.id), source_photo_count=2)
        queued.refresh_from_db()
        self.assertEqual(queued.status, TripMemoryVideoStatus.FAILED)

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_recover_republishes_a_queued_render_whose_message_was_lost(self, apply_async):
        apply_async.return_value = SimpleNamespace(id="memory-lost-task")
        lost = self._memory(self._photos(2))
        fresh = self._memory(self._photos(2))
        capped = self._memory(self._photos(2))
        TripMemoryVideo.objects.filter(pk=capped.pk).update(render_recovery_count=2)
        hour_ago = timezone.now() - timezone.timedelta(minutes=61)
        TripMemoryVideo.objects.filter(pk__in=[lost.pk, capped.pk]).update(updated_at=hour_ago)
        self.assertEqual(memory_render_summary()["overdue"], 2)

        with self.captureOnCommitCallbacks(execute=True):
            result = recover_stale_memory_renders(limit=25)

        self.assertEqual(result, {"requeued": 1, "failed": 1, "skipped": 0})
        apply_async.assert_called_once()
        self.assertEqual(apply_async.call_args.kwargs["args"], [str(lost.id)])
        lost.refresh_from_db()
        self.assertEqual((lost.status, lost.render_recovery_count, lost.celery_task_id),
                         (TripMemoryVideoStatus.QUEUED, 1, "memory-lost-task"))
        self.assertGreater(lost.updated_at, hour_ago)
        fresh.refresh_from_db()
        self.assertEqual((fresh.status, fresh.render_recovery_count), (TripMemoryVideoStatus.QUEUED, 0))
        capped.refresh_from_db()
        self.assertEqual((capped.status, capped.render_error_code), (TripMemoryVideoStatus.FAILED, "MEMORY_RENDER_STALE"))

        # The republished job waits another full interval before the next recovery.
        apply_async.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(recover_stale_memory_renders(limit=25)["requeued"], 0)
        apply_async.assert_not_called()

    @patch("memories.memory_video_services.render_trip_memory_video_task.apply_async")
    def test_recover_stale_rendering_memory_marks_failed_after_max_recoveries(
        self,
        apply_async,
    ):
        photos = self._photos(2)
        memory = self._memory(photos, status=TripMemoryVideoStatus.RENDERING)
        memory.render_started_at = timezone.now() - timezone.timedelta(minutes=20)
        memory.render_recovery_count = 2
        memory.save(update_fields=["render_started_at", "render_recovery_count", "updated_at"])

        with self.settings(TRIP_MEMORY_RENDER_STALE_SECONDS=900):
            result = recover_stale_memory_renders(limit=25)

        self.assertEqual(result, {"requeued": 0, "failed": 1, "skipped": 0})
        apply_async.assert_not_called()
        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
        self.assertEqual(memory.render_error_code, "MEMORY_RENDER_STALE")
        self.assertEqual(memory.render_error_message, "The video took too long to finish. Try again later.")
        self.assertIsNotNone(memory.render_finished_at)

    @patch("memories.memory_video_rendering.subprocess.run")
    def test_render_failures_keep_worker_details_out_of_messages_and_logs(self, run):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        command = ["ffmpeg", "-i", "private-input"]
        for failure in (
            subprocess.CalledProcessError(1, command, stderr="private-diagnostic"),
            subprocess.TimeoutExpired(command, 540, stderr=b"private-diagnostic"),
            RuntimeError("private-diagnostic"),
        ):
            with self.subTest(failure=type(failure).__name__):
                memory = self._memory(photos)
                run.reset_mock()
                run.side_effect = failure
                with self.assertLogs("memories", level="ERROR") as captured:
                    render_trip_memory_video_task(str(memory.id))

                run.assert_called_once()
                memory.refresh_from_db()
                self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
                self.assertEqual(memory.render_error_code, "MEMORY_RENDER_FAILED")
                self.assertEqual(memory.render_error_message, "We couldn't create the video. Try again later.")
                self.assertNotIn("private-", "\n".join(captured.output))

    @patch("memories.memory_video_services._mark_memory_render_failed", side_effect=RuntimeError("write failed"))
    @patch("memories.memory_video_services.render_memory_video", side_effect=subprocess.CalledProcessError(1, ["ffmpeg"]))
    def test_failure_write_error_does_not_chain_the_render_command(self, render, mark_failed):
        from memories.tasks import render_trip_memory_video_task

        memory = self._memory(self._photos(2))
        with self.assertLogs("memories", level="ERROR"), self.assertRaises(RuntimeError) as raised:
            render_trip_memory_video_task(str(memory.id))
        self.assertIsNone(raised.exception.__context__)

    def test_render_task_marks_failed_when_source_photo_file_is_missing(self):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2, save_medium=False)
        memory = self._memory(photos)

        render_trip_memory_video_task(str(memory.id))

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
        self.assertEqual(memory.render_error_code, "MEMORY_SOURCE_UNAVAILABLE")
        self.assertEqual(
            memory.render_error_message,
            "A photo or music track is unavailable. Try again later or choose different photos.",
        )
        self.assertIsNotNone(memory.render_finished_at)

    @patch("memories.memory_video_services.render_memory_video")
    def test_render_task_marks_source_unavailable_when_music_asset_is_missing(
        self,
        render_memory_video,
    ):
        from memories.memory_video_rendering import MemoryVideoAudioSourceUnavailable
        from memories.tasks import render_trip_memory_video_task

        render_memory_video.side_effect = MemoryVideoAudioSourceUnavailable(
            "Music track asset is not available."
        )
        photos = self._photos(2)
        memory = self._memory(photos)

        render_trip_memory_video_task(str(memory.id))

        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.FAILED)
        self.assertEqual(memory.render_error_code, "MEMORY_SOURCE_UNAVAILABLE")
        self.assertIn("music track", memory.render_error_message.lower())

    @patch("memories.memory_video_services.render_memory_video")
    def test_render_task_does_nothing_when_memory_was_deleted_before_claim(self, render_memory_video):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        memory = self._memory(photos)
        memory_id = memory.id
        memory.delete()

        render_trip_memory_video_task(str(memory_id))

        render_memory_video.assert_not_called()
        self.assertFalse(TripMemoryVideo.objects.filter(pk=memory_id).exists())

    @patch("memories.memory_video_services.render_memory_video")
    def test_render_task_does_not_overwrite_non_queued_memory(self, render_memory_video):
        from memories.tasks import render_trip_memory_video_task

        photos = self._photos(2)
        memory = self._memory(photos, status=TripMemoryVideoStatus.READY)
        memory.duration_seconds = 99
        memory.save(update_fields=["duration_seconds", "updated_at"])

        render_trip_memory_video_task(str(memory.id))

        render_memory_video.assert_not_called()
        memory.refresh_from_db()
        self.assertEqual(memory.status, TripMemoryVideoStatus.READY)
        self.assertEqual(memory.duration_seconds, 99)


class MemoryVideoRenderingHelperTests(TestCase):
    def setUp(self) -> None:
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(MEDIA_ROOT=self.tempdir.name)
        self.override.enable()

    def tearDown(self) -> None:
        self.override.disable()
        self.tempdir.cleanup()

    @staticmethod
    def _final_mux_call(run):
        """Return the args of the final concat/mux ffmpeg invocation."""
        for call in run.call_args_list:
            args = call.args[0]
            if "concat" in args and ("-stream_loop" in args or "lavfi" in args):
                return args
        raise AssertionError("No final mux ffmpeg call was recorded.")

    @patch("memories.memory_video_rendering.subprocess.run")
    def test_ffmpeg_args_use_required_profile_audio_track_and_list_form(self, run):
        from memories.memory_video_rendering import render_memory_video

        with self.settings(TRIP_MEMORY_SECONDS_PER_PHOTO=3):
            output_dir = Path(default_storage.location) / "tmp-render-args"
            output_dir.mkdir(parents=True, exist_ok=True)
            source_image = output_dir / "source.webp"
            output_video = output_dir / "video.mp4"
            output_poster = output_dir / "poster.webp"
            source_image.write_bytes(b"image")

            render_memory_video(
                source_image_paths=[source_image],
                output_video_path=output_video,
                output_poster_path=output_poster,
                music_key=MUSIC_KEY,
            )

        # Stage 1 renders each photo into its own cinematic clip.
        clip_args = run.call_args_list[0].args[0]
        clip_joined = " ".join(clip_args)
        self.assertIsInstance(clip_args, list)
        self.assertIn("-filter_complex", clip_args)
        self.assertIn("zoompan", clip_joined)
        self.assertIn("overlay", clip_joined)
        self.assertIn("gblur", clip_joined)
        self.assertIn("libx264", clip_args)

        # The final mux carries the looped CC0 track and bounds it with -t
        # (never -shortest, which OOMs against an infinite audio loop).
        final_args = self._final_mux_call(run)
        final_joined = " ".join(final_args)
        from memories.music_catalog import (
            get_memory_music_track,
            resolve_music_asset_path,
        )

        asset_path = resolve_music_asset_path(get_memory_music_track(MUSIC_KEY))
        self.assertIsNotNone(asset_path)
        self.assertIn("-stream_loop", final_args)
        self.assertIn(str(asset_path), final_args)
        self.assertNotIn("-shortest", final_args)
        self.assertIn("-t", final_args)
        self.assertIn("aac", final_args)
        self.assertIn("yuv420p", final_args)
        self.assertIn("afade=t=in:st=0:d=2", final_joined)
        self.assertIn("afade=t=out", final_joined)
        self.assertNotIn("anullsrc", final_joined)
        self.assertIn(str(output_video), final_args)
        self.assertNotIsInstance(final_args, str)

        # Every ffmpeg call is silenced and bounded by the configured timeout.
        for call in run.call_args_list:
            self.assertEqual(call.kwargs["stdout"], subprocess.DEVNULL)
            self.assertEqual(call.kwargs["stderr"], subprocess.DEVNULL)
            self.assertEqual(call.kwargs["timeout"], 540)

    @patch("memories.memory_video_rendering.subprocess.run")
    def test_ffmpeg_failure_logs_only_exit_code_and_reraises(self, run):
        from memories.memory_video_rendering import _run_ffmpeg

        run.side_effect = subprocess.CalledProcessError(
            returncode=1,
            cmd=["ffmpeg", "-bad-filter"],
            stderr="bad filtergraph\nsource image decode failed",
        )

        with self.assertLogs("memories.memory_video_rendering", level="ERROR") as captured:
            with self.assertRaises(subprocess.CalledProcessError):
                _run_ffmpeg(["ffmpeg", "-bad-filter"], timeout=5)

        self.assertIn("exit code 1", captured.output[0])
        self.assertNotIn("bad filtergraph", "\n".join(captured.output))

    @patch("memories.memory_video_rendering.resolve_music_asset_path", return_value=None)
    @patch("memories.memory_video_rendering.subprocess.run")
    def test_ffmpeg_falls_back_to_synth_audio_when_asset_missing(self, run, _resolve):
        from memories.memory_video_rendering import render_memory_video

        with self.settings(TRIP_MEMORY_SECONDS_PER_PHOTO=3):
            output_dir = Path(default_storage.location) / "tmp-render-synth"
            output_dir.mkdir(parents=True, exist_ok=True)
            source_image = output_dir / "source.webp"
            output_video = output_dir / "video.mp4"
            output_poster = output_dir / "poster.webp"
            source_image.write_bytes(b"image")

            render_memory_video(
                source_image_paths=[source_image],
                output_video_path=output_video,
                output_poster_path=output_poster,
                music_key=MUSIC_KEY,
            )

        final_args = self._final_mux_call(run)
        # With no bundled asset, the render still produces audible video via the
        # synth fallback (lavfi) rather than a silent track.
        self.assertIn("lavfi", final_args)
        self.assertNotIn("-stream_loop", final_args)
        self.assertNotIn("anullsrc", " ".join(final_args))

    @patch("memories.memory_video_rendering.resolve_music_asset_path", return_value=None)
    @patch("memories.memory_video_rendering.get_memory_music_track")
    def test_missing_music_without_asset_or_fallback_raises_source_error(
        self,
        get_track,
        _resolve,
    ):
        from memories.memory_video_rendering import (
            MemoryVideoAudioSourceUnavailable,
            _resolve_audio_input,
        )

        get_track.return_value = SimpleNamespace(ffmpeg_audio_filter="")

        with self.assertRaises(MemoryVideoAudioSourceUnavailable):
            _resolve_audio_input(music_key="missing-track", music_path=None)

    def test_clip_render_args_have_no_crossfade(self) -> None:
        from memories.memory_video_rendering import (
            _build_clip_render_args,
            _load_profile,
        )

        with self.settings(TRIP_MEMORY_SECONDS_PER_PHOTO=4):
            profile = _load_profile()
            args = _build_clip_render_args(
                image_path=Path("/tmp/p.webp"),
                index=0,
                output_path=Path("/tmp/clip.mp4"),
                profile=profile,
            )

        joined = " ".join(args)
        # A single clip carries Ken Burns motion but no transition or audio.
        self.assertIn("zoompan", joined)
        self.assertNotIn("xfade", joined)
        self.assertIn("-an", args)

    def test_transition_args_crossfade_only_clip_edges(self) -> None:
        from memories.memory_video_rendering import (
            _build_transition_args,
            _load_profile,
        )

        with self.settings(
            TRIP_MEMORY_SECONDS_PER_PHOTO=4,
            TRIP_MEMORY_TRANSITION_SECONDS=0.8,
        ):
            profile = _load_profile()
            args = _build_transition_args(
                prev_clip_path=Path("/tmp/a.mp4"),
                next_clip_path=Path("/tmp/b.mp4"),
                output_path=Path("/tmp/t.mp4"),
                profile=profile,
            )

        joined = " ".join(args)
        # Only the 0.8s touching edges feed xfade, so memory stays bounded.
        self.assertIn("xfade=transition=fade", joined)
        self.assertIn("duration=0.8", joined)
        # The previous clip is seeked to its final 0.8s (tail at 4 - 0.8 = 3.2).
        self.assertIn("3.2", joined)
        self.assertEqual(args.count("-i"), 2)

    def test_concat_lines_interleave_bodies_and_transitions(self) -> None:
        from memories.memory_video_rendering import (
            _build_concat_lines,
            _load_profile,
        )

        clips = [Path(f"/tmp/clip-{i}.mp4") for i in range(3)]
        transitions = [Path(f"/tmp/trans-{i}.mp4") for i in range(2)]
        with self.settings(
            TRIP_MEMORY_SECONDS_PER_PHOTO=4,
            TRIP_MEMORY_TRANSITION_SECONDS=0.8,
        ):
            profile = _load_profile()
            lines = _build_concat_lines(
                clip_paths=clips,
                transition_paths=transitions,
                profile=profile,
            )

        text = "\n".join(lines)
        # body0 -> trans0 -> body1 -> trans1 -> body2.
        for clip in clips:
            self.assertIn(str(clip), text)
        for transition in transitions:
            self.assertIn(str(transition), text)
        # First clip stops where its outgoing transition begins (4 - 0.8 = 3.2).
        self.assertIn("outpoint 3.2", text)
        # Following clips start after the incoming transition edge.
        self.assertIn("inpoint 0.8", text)
        # Total duration = 3*4 - 2*0.8 = 10.4 seconds.
        self.assertAlmostEqual(profile.total_duration(3), 10.4, places=6)

    def test_zero_transition_concat_uses_full_clips_without_xfade_segments(self) -> None:
        from memories.memory_video_rendering import (
            _build_concat_lines,
            _load_profile,
        )

        clips = [Path(f"/tmp/clip-{i}.mp4") for i in range(3)]
        with self.settings(
            TRIP_MEMORY_SECONDS_PER_PHOTO=4,
            TRIP_MEMORY_TRANSITION_SECONDS=0,
        ):
            profile = _load_profile()
            lines = _build_concat_lines(
                clip_paths=clips,
                transition_paths=[],
                profile=profile,
            )

        text = "\n".join(lines)
        self.assertEqual([line for line in lines if line.startswith("file ")], [
            "file '/tmp/clip-0.mp4'",
            "file '/tmp/clip-1.mp4'",
            "file '/tmp/clip-2.mp4'",
        ])
        self.assertNotIn("inpoint", text)
        self.assertNotIn("outpoint", text)
        self.assertAlmostEqual(profile.total_duration(3), 12, places=6)

    def test_single_photo_concat_has_only_the_clip(self) -> None:
        from memories.memory_video_rendering import (
            _build_concat_lines,
            _load_profile,
        )

        with self.settings(TRIP_MEMORY_SECONDS_PER_PHOTO=4):
            profile = _load_profile()
            lines = _build_concat_lines(
                clip_paths=[Path("/tmp/only.mp4")],
                transition_paths=[],
                profile=profile,
            )

        text = "\n".join(lines)
        self.assertIn("/tmp/only.mp4", text)
        self.assertNotIn("inpoint", text)
        self.assertNotIn("outpoint", text)
        self.assertAlmostEqual(profile.total_duration(1), 4, places=6)
