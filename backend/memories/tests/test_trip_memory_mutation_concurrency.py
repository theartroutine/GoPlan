from __future__ import annotations

import io
import threading
import time
import uuid
from functools import partial
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import close_old_connections, connection, connections, transaction
from django.test import TransactionTestCase, override_settings
from PIL import Image as PILImage

from memories import services
from memories.memory_video_services import create_trip_memory_video
from memories.models import (
    TripMemoryVideo,
    TripMemoryVideoSourceMode,
    TripPhoto,
)
from memories.services import create_trip_photos
from test_helpers import create_completed_user, create_trip_with_captain
from trips.models import MemberStatus, Trip, TripMember, TripRole, TripStatus
from trips.services import TripTerminalError


_make_trip = partial(create_trip_with_captain, name="Memory Race Trip")


def _add_member(trip: Trip, user, *, role=TripRole.MEMBER) -> TripMember:
    return TripMember.objects.create(
        trip=trip,
        user=user,
        role=role,
        status=MemberStatus.ACTIVE,
    )


def _make_image_upload() -> SimpleUploadedFile:
    buf = io.BytesIO()
    PILImage.new("RGB", (1200, 900), "navy").save(buf, format="JPEG")
    return SimpleUploadedFile(
        "trip-photo.jpg",
        buf.getvalue(),
        content_type="image/jpeg",
    )


def _make_photo(trip: Trip, uploader, *, index: int) -> TripPhoto:
    return TripPhoto.objects.create(
        trip=trip,
        uploaded_by=uploader,
        original_filename=f"photo-{index}.jpg",
        original_width=1200,
        original_height=900,
        thumbnail=f"trip-photos/{trip.id}/photo-{index}-thumb.webp",
        medium=f"trip-photos/{trip.id}/photo-{index}-medium.webp",
        thumbnail_width=480,
        thumbnail_height=360,
        medium_width=1200,
        medium_height=900,
    )


class TripMemoryMutationConcurrencyTests(TransactionTestCase):
    def setUp(self) -> None:
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(
            MEDIA_ROOT=self.tempdir.name,
            TRIP_MEMORY_MIN_PHOTOS=5,
            TRIP_MEMORY_MAX_PHOTOS=50,
            TRIP_MEMORY_AUTO_PICK_PHOTOS=20,
            TRIP_PHOTO_MAX_BYTES=10 * 1024 * 1024,
            TRIP_PHOTO_MAX_SOURCE_PIXELS=45_000_000,
            TRIP_PHOTO_THUMBNAIL_MAX_EDGE=480,
            TRIP_PHOTO_MEDIUM_MAX_EDGE=2560,
            TRIP_PHOTO_WEBP_QUALITY=84,
            TRIP_PHOTO_MAX_FILES_PER_UPLOAD=20,
            TRIP_PHOTO_MAX_UPLOAD_BYTES=50 * 1024 * 1024,
            TRIP_PHOTO_MAX_UPLOAD_SOURCE_PIXELS=90_000_000,
            TRIP_PHOTO_MAX_DECODED_BYTES=160 * 1024 * 1024,
        )
        self.override.enable()
        self.captain = create_completed_user(
            "memory-race-cap@example.com",
            "memoryracecap",
            "MRC001",
        )
        self.member = create_completed_user(
            "memory-race-member@example.com",
            "memoryracemem",
            "MRM001",
        )
        self.trip = _make_trip(self.captain)
        _add_member(self.trip, self.member)

    def tearDown(self) -> None:
        self.override.disable()
        self.tempdir.cleanup()

    def _run_in_thread(self, target):
        outcome = {}

        def runner():
            close_old_connections()
            try:
                outcome["value"] = target()
            except Exception as exc:  # pragma: no cover - asserted by caller
                outcome["error"] = exc
            finally:
                close_old_connections()
                connections.close_all()

        thread = threading.Thread(target=runner)
        thread.start()
        return thread, outcome

    def _start_cancel_transition(self):
        transition_started = threading.Event()
        allow_commit = threading.Event()

        def cancel_trip_worker():
            with transaction.atomic():
                locked_trip = Trip.objects.select_for_update().get(pk=self.trip.pk)
                locked_trip.status = TripStatus.CANCELLED
                locked_trip.save(update_fields=["status"])
                transition_started.set()
                if not allow_commit.wait(timeout=5):
                    raise AssertionError("Timed out waiting to commit cancelled trip.")

        close_thread, close_outcome = self._run_in_thread(cancel_trip_worker)
        self.assertTrue(transition_started.wait(timeout=5))
        return allow_commit, close_thread, close_outcome

    def test_concurrent_review_retries_store_one_photo(self):
        review_id = uuid.uuid4()
        ready = threading.Barrier(2, timeout=5)

        def upload():
            file = _make_image_upload()
            ready.wait()
            return create_trip_photos(
                trip_id=self.trip.pk, actor=self.member, files=[file], review_id=review_id,
            )[0].pk

        workers = [self._run_in_thread(upload) for _ in range(2)]
        for thread, outcome in workers:
            thread.join(timeout=10)
            self.assertFalse(thread.is_alive())
            self.assertNotIn("error", outcome)
        self.assertEqual(workers[0][1]["value"], workers[1][1]["value"])
        self.assertEqual(TripPhoto.objects.count(), 1)

    def _retry_during_delete(self, *, reupload):
        upload = partial(
            create_trip_photos, trip_id=self.trip.pk, actor=self.member, review_id=uuid.uuid4(),
        )
        original = upload(files=[_make_image_upload()])[0]
        locking = threading.Event()
        get_membership = services._get_active_membership
        render = services._render_trip_photo_variants

        def signal_lock(*args, **kwargs):
            if kwargs.get("for_update"):
                locking.set()
            return get_membership(*args, **kwargs)

        def render_unlocked(*args, **kwargs):
            self.assertFalse(reupload, "The replacement already has both variants.")
            self.assertFalse(connection.in_atomic_block)
            return render(*args, **kwargs)

        def retry():
            with (
                patch.object(services, "_get_active_membership", side_effect=signal_lock),
                patch.object(services, "_render_trip_photo_variants", side_effect=render_unlocked),
            ):
                return upload(files=[_make_image_upload()])

        with transaction.atomic():
            services.delete_trip_photo(
                trip_id=self.trip.pk, photo_id=original.pk, actor=self.member,
            )
            if reupload:
                replacement = upload(files=[_make_image_upload()])[0]
            # Other transactions still see the original row until this delete commits.
            thread, outcome = self._run_in_thread(retry)
            self.assertTrue(locking.wait(timeout=5))

        thread.join(timeout=10)
        self.assertFalse(thread.is_alive())
        self.assertNotIn("error", outcome)
        current = TripPhoto.objects.get()
        self.assertNotEqual(current.pk, original.pk)
        self.assertEqual(outcome["value"], [current])
        if reupload:
            self.assertEqual(current.pk, replacement.pk)

    def test_review_retry_recreates_photo_deleted_while_waiting_for_trip_lock(self):
        self._retry_during_delete(reupload=False)

    def test_review_retry_returns_replacement_when_key_and_count_stay_the_same(self):
        self._retry_during_delete(reupload=True)

    def test_create_trip_photos_waits_for_cancelled_trip_transition(self):
        allow_commit, close_thread, close_outcome = self._start_cancel_transition()

        create_thread, create_outcome = self._run_in_thread(
            lambda: create_trip_photos(
                trip_id=self.trip.id,
                actor=self.member,
                files=[_make_image_upload()],
            )
        )

        time.sleep(0.2)
        self.assertTrue(create_thread.is_alive())

        allow_commit.set()
        create_thread.join(timeout=5)
        close_thread.join(timeout=5)

        self.assertFalse(close_thread.is_alive())
        self.assertIsNone(close_outcome.get("error"))
        self.assertFalse(create_thread.is_alive())
        self.assertIsInstance(create_outcome.get("error"), TripTerminalError)
        self.assertEqual(TripPhoto.objects.count(), 0)

    def test_create_trip_memory_video_waits_for_cancelled_trip_transition(self):
        photos = [_make_photo(self.trip, self.member, index=index) for index in range(5)]
        allow_commit, close_thread, close_outcome = self._start_cancel_transition()

        with patch(
            "memories.memory_video_services.render_trip_memory_video_task.apply_async"
        ) as enqueue:
            create_thread, create_outcome = self._run_in_thread(
                lambda: create_trip_memory_video(
                    trip_id=self.trip.id,
                    actor=self.member,
                    title="Race recap",
                    source_mode=TripMemoryVideoSourceMode.MANUAL,
                    photo_ids=[photo.id for photo in photos],
                )
            )

            time.sleep(0.2)
            self.assertTrue(create_thread.is_alive())

            allow_commit.set()
            create_thread.join(timeout=5)

        close_thread.join(timeout=5)

        self.assertFalse(close_thread.is_alive())
        self.assertIsNone(close_outcome.get("error"))
        self.assertFalse(create_thread.is_alive())
        self.assertIsInstance(create_outcome.get("error"), TripTerminalError)
        self.assertEqual(TripMemoryVideo.objects.count(), 0)
        enqueue.assert_not_called()
