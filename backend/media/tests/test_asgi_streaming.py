import asyncio
from io import BytesIO
from unittest.mock import patch

from django.core.handlers.asgi import ASGIHandler
from django.test import SimpleTestCase

from configs.asgi import application
from media.services import PublicMediaFile


class PublicMediaASGITests(SimpleTestCase):
    async def download(self, data, *, disconnect=False):
        source = BytesIO(data)
        source.name = "trip-covers/cover.webp"
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/api/media/files/trip-covers/cover.webp",
            "headers": [(b"host", b"testserver")],
        }
        incoming = asyncio.Queue()
        incoming.put_nowait({"type": "http.request", "body": b""})
        messages = []

        async def send(message):
            messages.append(message)
            if message.get("body") and disconnect:
                incoming.put_nowait({"type": "http.disconnect"})
                await asyncio.Future()  # Wait for Django to cancel the blocked send.

        with (
            patch(
                "media.views.open_public_media_file",
                return_value=PublicMediaFile(source, "image/webp"),
            ),
            patch.object(source, "read", wraps=source.read) as read,
        ):
            await asyncio.wait_for(application(scope, incoming.get, send), timeout=5)

        self.assertTrue(source.closed)
        self.assertEqual(messages[0]["status"], 200)
        headers = dict(messages[0]["headers"])
        self.assertEqual(headers[b"Content-Length"], str(len(data)).encode())
        self.assertEqual(headers[b"Content-Disposition"], b'inline; filename="cover.webp"')
        self.assertEqual(headers[b"Content-Type"], b"image/webp")
        self.assertEqual(headers[b"Cache-Control"], b"public, max-age=31536000, immutable")
        return messages[1:], read

    async def test_disconnect_does_not_read_the_rest_of_the_file(self):
        first = b"a" * ASGIHandler.chunk_size
        messages, read = await self.download(first + b"unread", disconnect=True)
        self.assertEqual([message["body"] for message in messages], [first])
        read.assert_called_once_with(ASGIHandler.chunk_size)

    async def test_complete_response_includes_short_tail_and_end_marker(self):
        first = b"a" * ASGIHandler.chunk_size
        messages, _ = await self.download(first + b"tail")
        self.assertEqual([message.get("body", b"") for message in messages], [first, b"tail", b""])
        self.assertFalse(messages[-1].get("more_body", False))

    async def test_empty_file_sends_only_the_end_marker(self):
        messages, _ = await self.download(b"")
        self.assertEqual(len(messages), 1)
        self.assertFalse(messages[0].get("body"))
        self.assertFalse(messages[0].get("more_body", False))
