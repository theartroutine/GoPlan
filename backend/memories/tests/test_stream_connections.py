from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from django.core.files.storage import default_storage
from django.db import connection, connections, transaction
from rest_framework.test import APITransactionTestCase

from memories.models import (
    TripMemoryVideo,
    TripMemoryVideoSourceMode,
    TripMemoryVideoStatus,
    TripPhoto,
)
from test_helpers import auth_headers, create_completed_user, create_trip_with_captain


class StreamConnectionTests(APITransactionTestCase):
    # TestCase's outer atomic block would mask the normal request lifecycle.
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(self.settings(MEDIA_ROOT=root))
        (root / "video.mp4").write_bytes(b"0123456789")
        (root / "photo.webp").write_bytes(b"photo")
        user = create_completed_user("stream@example.com", "stream", "STR001")
        self.auth = auth_headers(user)
        self.trip = create_trip_with_captain(user)
        memory = TripMemoryVideo.objects.create(
            trip=self.trip,
            created_by=user,
            status=TripMemoryVideoStatus.READY,
            source_mode=TripMemoryVideoSourceMode.MANUAL,
            video_file="video.mp4",
            poster_file="photo.webp",
            share_enabled=True,
            share_slug="shared",
        )
        self.asset = f"/api/trips/{self.trip.pk}/memories/{memory.pk}"
        self.photo = TripPhoto.objects.create(
            trip=self.trip, original_filename="one.jpg", medium="photo.webp",
            original_width=1, original_height=1, medium_width=1, medium_height=1,
            thumbnail="photo.webp", thumbnail_width=1, thumbnail_height=1,
        )
        self.photo_asset = f"/api/trips/{self.trip.pk}/photos/{self.photo.pk}"

    def read_stream(self, response, status):
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, status)
        self.assertIsNone(connection.connection)
        with patch.object(connections["default"], "connect", side_effect=AssertionError):
            return b"".join(response.streaming_content)

    def test_video_streams_release_before_first_byte_and_stay_disconnected(self):
        for path, headers in [
            (f"{self.asset}/video", self.auth),
            ("/api/public/memories/shared/video", {}),
        ]:
            with self.subTest(path=path):
                response = self.client.get(path, HTTP_RANGE="bytes=3-5", **headers)
                self.assertEqual(self.read_stream(response, 206), b"345")

    def test_full_download_releases_before_first_byte(self):
        response = self.client.get(f"{self.asset}/download", **self.auth)
        self.assertEqual(self.read_stream(response, 200), b"0123456789")

    def test_photo_download_releases_before_full_and_partial_reads(self):
        url = f"{self.photo_asset}/download"
        full = self.client.get(url, **self.auth)
        self.assertEqual(self.read_stream(full, 200), b"photo")
        partial = self.client.get(url, HTTP_RANGE="bytes=1-3", **self.auth)
        self.assertEqual(partial["Content-Range"], "bytes 1-3/5")
        self.assertEqual(self.read_stream(partial, 206), b"hot")

    def test_photo_disconnect_before_first_read_closes_file_without_reconnecting(self):
        source = BytesIO(b"photo")
        with patch.object(default_storage, "open", return_value=source):
            response = self.client.get(f"{self.photo_asset}/download", **self.auth)
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(connection.connection)
        self.assertEqual(source.tell(), 0)
        with patch.object(connections["default"], "connect", side_effect=AssertionError):
            response.close()
        self.assertTrue(source.closed)

    def zip_response(self):
        return self.client.post(
            f"/api/trips/{self.trip.pk}/photos/download",
            {"photo_ids": [str(self.photo.pk)]}, format="json", **self.auth,
        )

    def test_zip_releases_before_first_byte_and_stays_disconnected(self):
        response = self.zip_response()
        with ZipFile(BytesIO(self.read_stream(response, 200))) as archive:
            self.assertEqual(archive.read("one.webp"), b"photo")

    def test_midstream_read_failure_closes_file_without_reconnecting(self):
        for kind in ("video", "photo", "zip"):
            source = BytesIO()
            with (
                self.subTest(kind=kind),
                patch.object(default_storage, "open", return_value=source),
                patch.object(source, "read", side_effect=[b"ab", OSError("read failed")]),
            ):
                if kind == "video":
                    response = self.client.get(f"{self.asset}/download", **self.auth)
                elif kind == "photo":
                    response = self.client.get(f"{self.photo_asset}/download", **self.auth)
                else:
                    response = self.zip_response()
                with self.assertRaisesRegex(OSError, "read failed"):
                    self.read_stream(response, 200)
                self.assertTrue(source.closed)
                self.assertIsNone(connection.connection)

    def test_previews_and_invalid_ranges_keep_normal_request_lifetime(self):
        for path in (
            f"{self.asset}/poster",
            f"{self.photo_asset}/medium",
            f"{self.photo_asset}/thumbnail",
        ):
            with self.subTest(path=path):
                preview = self.client.get(path, **self.auth)
                self.addCleanup(preview.close)
                self.assertEqual(preview.status_code, 200)
                self.assertIsNotNone(connection.connection)
        for path in (f"{self.asset}/video", f"{self.photo_asset}/download"):
            with self.subTest(path=path):
                invalid = self.client.get(path, HTTP_RANGE="bytes=20-", **self.auth)
                self.assertEqual(invalid.status_code, 416)
                self.assertIsNotNone(connection.connection)

    def test_stream_preserves_caller_transaction(self):
        with transaction.atomic():
            response = self.client.get(f"{self.asset}/video", **self.auth)
            self.assertEqual(b"".join(response.streaming_content), b"0123456789")
            photo = self.client.get(f"{self.photo_asset}/download", **self.auth)
            self.assertEqual(b"".join(photo.streaming_content), b"photo")
            self.assertTrue(TripMemoryVideo.objects.exists())

    def test_stream_preserves_manually_disabled_autocommit(self):
        transaction.set_autocommit(False)
        try:
            response = self.client.get(f"{self.asset}/video", **self.auth)
            self.assertEqual(b"".join(response.streaming_content), b"0123456789")
            self.assertFalse(transaction.get_autocommit())
        finally:
            transaction.rollback()
            transaction.set_autocommit(True)
