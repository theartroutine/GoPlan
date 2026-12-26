from __future__ import annotations

import importlib
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock
from wsgiref.util import FileWrapper

from django.core.handlers.wsgi import WSGIHandler
from django.test import RequestFactory, override_settings
from django.urls import clear_url_caches
from rest_framework.test import APITestCase


class PublicMediaFileTests(APITestCase):
    def setUp(self):
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(MEDIA_ROOT=self.tempdir.name, DEBUG=False)
        self.override.enable()

    def tearDown(self):
        self.override.disable()
        self.tempdir.cleanup()

    def write_media_file(self, relative_path: str, content: bytes = b"image-bytes") -> None:
        path = Path(self.tempdir.name) / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    def test_serves_avatar_when_debug_false(self):
        self.write_media_file("avatars/2026/05/avatar.webp", b"avatar-webp")

        response = self.client.get("/api/media/files/avatars/2026/05/avatar.webp")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"avatar-webp")
        self.assertEqual(response["Content-Type"], "image/webp")
        self.assertEqual(
            response["Cache-Control"],
            "public, max-age=31536000, immutable",
        )

    def test_serves_trip_cover_when_debug_false(self):
        self.write_media_file("trip-covers/cover.jpg", b"cover-jpg")

        response = self.client.get("/api/media/files/trip-covers/cover.jpg")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"cover-jpg")
        self.assertEqual(response["Content-Type"], "image/jpeg")

    def test_wsgi_uses_the_server_file_wrapper(self):
        self.write_media_file("avatars/avatar.webp", b"avatar-webp")
        environ = RequestFactory().get("/api/media/files/avatars/avatar.webp").environ
        environ["wsgi.file_wrapper"] = FileWrapper

        response = WSGIHandler()(environ, Mock())
        self.addCleanup(response.close)
        self.assertIsInstance(response, FileWrapper)
        self.assertEqual(b"".join(response), b"avatar-webp")

    def test_rejects_non_public_prefix(self):
        self.write_media_file("private/secret.webp", b"secret")

        response = self.client.get("/api/media/files/private/secret.webp")

        self.assertEqual(response.status_code, 404)

    def test_rejects_trip_photos_prefix(self):
        self.write_media_file("trip-photos/trip-id/photo.webp", b"private-photo")

        response = self.client.get("/api/media/files/trip-photos/trip-id/photo.webp")

        self.assertEqual(response.status_code, 404)

    def test_rejects_path_traversal(self):
        response = self.client.get("/api/media/files/avatars/../private/secret.webp")

        self.assertEqual(response.status_code, 404)

    def test_missing_file_returns_404(self):
        response = self.client.get("/api/media/files/avatars/missing.webp")

        self.assertEqual(response.status_code, 404)


class DebugMediaRouteTests(APITestCase):
    """DEBUG serves public media under MEDIA_URL and never the rest of MEDIA_ROOT."""

    def setUp(self):
        self.tempdir = TemporaryDirectory()
        self.override = override_settings(MEDIA_ROOT=self.tempdir.name, DEBUG=True)
        self.override.enable()
        self.reload_urls()

    def tearDown(self):
        self.override.disable()
        self.reload_urls()
        self.tempdir.cleanup()

    @staticmethod
    def reload_urls():
        import configs.urls

        importlib.reload(configs.urls)
        clear_url_caches()

    def write_media_file(self, relative_path: str, content: bytes) -> None:
        path = Path(self.tempdir.name) / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    def test_serves_public_avatar_and_cover(self):
        self.write_media_file("avatars/2026/05/avatar.webp", b"avatar-webp")
        self.write_media_file("trip-covers/cover.jpg", b"cover-jpg")

        for url, body in (
            ("/media/avatars/2026/05/avatar.webp", b"avatar-webp"),
            ("/media/trip-covers/cover.jpg", b"cover-jpg"),
        ):
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(b"".join(response.streaming_content), body)

    def test_does_not_serve_private_trip_media_anonymously(self):
        for relative_path in (
            "trip-photos/photo.webp",
            "trip-photos/trip-id/abc_medium.webp",
            "trip-memory-videos/memory-id/r/attempt/video.mp4",
            "trip-memory-videos/memory-id/r/attempt/poster.jpg",
            "private/secret.webp",
        ):
            self.write_media_file(relative_path, b"private")
            with self.subTest(path=relative_path):
                self.assertEqual(self.client.get(f"/media/{relative_path}").status_code, 404)

    def test_rejects_traversal_from_public_prefix(self):
        self.write_media_file("trip-photos/photo.webp", b"private")

        for url in ("/media/avatars/../trip-photos/photo.webp", "/media/avatars/%2e%2e/trip-photos/photo.webp"):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 404)
