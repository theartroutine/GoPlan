import asyncio
import threading
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zipfile import ZipFile

from daphne.http_protocol import WebRequest
from daphne.server import Server
from django.test import SimpleTestCase

from configs.asgi import application
from configs.media_flow import with_media_flow_control
from memories.memory_video_streaming import range_streaming_response
from memories.views import TripPhotoBulkDownloadAPIView

TRIP_ID = "11111111-1111-4111-8111-111111111111"
VIDEO = "/api/public/memories/demo/video"
ZIP = f"/api/trips/{TRIP_ID}/photos/download"


class TrackingFile(BytesIO):
    def __init__(self, data):
        super().__init__(data)
        self.reads = []
        self.threads = set()

    def read(self, size=-1):
        self.threads.add(threading.get_ident())
        self.reads.append((self.tell(), size))
        return super().read(size)

    def close(self):
        self.threads.add(threading.get_ident())
        super().close()


class MediaASGITests(SimpleTestCase):
    async def download(self, source, *, path=VIDEO, byte_range="", disconnect=False):
        field = SimpleNamespace(
            name="asset",
            size=source.getbuffer().nbytes,
            storage=SimpleNamespace(open=lambda name, mode: source),
        )
        scope = {
            "type": "http",
            "path": path,
            "method": "POST" if path == ZIP else "GET",
            "headers": [(b"host", b"testserver"), (b"content-type", b"application/json")],
        }
        if byte_range:
            scope["headers"].append((b"range", byte_range.encode()))
        body = ('{"photo_ids":["' + TRIP_ID + '"]}').encode() if path == ZIP else b""
        scope["headers"].append((b"content-length", str(len(body)).encode()))
        incoming = asyncio.Queue()
        incoming.put_nowait({"type": "http.request", "body": body})
        messages = []
        first_reads = []

        async def send(message):
            messages.append(message)
            if message.get("body") and not first_reads:
                first_reads.extend(source.reads)
                if disconnect:
                    incoming.put_nowait({"type": "http.disconnect"})
                    await asyncio.Future()  # Django must cancel the blocked send.

        membership = SimpleNamespace(trip=SimpleNamespace(name="Trip"))
        with (
            patch(
                "memories.views.get_public_memory_video_file",
                return_value=SimpleNamespace(field=field),
            ),
            patch.object(TripPhotoBulkDownloadAPIView, "permission_classes", []),
            patch(
                "memories.views.get_trip_photos_for_download",
                return_value=(membership, [("one.webp", field)]),
            ),
        ):
            await asyncio.wait_for(application(scope, incoming.get, send), timeout=5)

        self.assertNotIn(threading.get_ident(), source.threads)
        self.assertTrue(source.closed)
        self.assertEqual(len(first_reads), 1)
        self.assertGreater(first_reads[0][1], 0)
        self.assertLessEqual(first_reads[0][1], 1024 * 1024)
        return messages[0]["status"], b"".join(m.get("body", b"") for m in messages)

    async def test_disconnect_stops_after_one_read(self):
        for path, byte_range in [(VIDEO, ""), (VIDEO, "bytes=7-"), (ZIP, "")]:
            with self.subTest(path=path, byte_range=byte_range):
                source = TrackingFile(bytes(3 * 1024 * 1024))
                status, body = await self.download(
                    source, path=path, byte_range=byte_range, disconnect=True,
                )
                self.assertEqual(status, 206 if byte_range else 200)
                self.assertTrue(body)
                self.assertEqual(len(source.reads), 1)
                self.assertEqual(source.reads[0][0], 7 if byte_range else 0)

    async def test_range_reads_only_requested_bytes(self):
        source = TrackingFile(b"0123456789")
        self.assertEqual(await self.download(source, byte_range="bytes=3-5"), (206, b"345"))
        self.assertEqual(source.reads, [(3, 3)])

    async def test_zip_includes_data_and_central_directory(self):
        data = b"photo" * 250000
        status, body = await self.download(TrackingFile(data), path=ZIP)
        self.assertEqual(status, 200)
        with ZipFile(BytesIO(body)) as archive:
            self.assertEqual(archive.read("one.webp"), data)

    async def test_cancellation_during_read_closes_on_the_same_worker(self):
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        release = threading.Event()

        class SlowFile(TrackingFile):
            def read(self, size):
                loop.call_soon_threadsafe(started.set)
                if not release.wait(timeout=3):
                    raise TimeoutError("Read blocked the event loop")
                return super().read(size)

        source = SlowFile(b"video")
        response = range_streaming_response(
            field=SimpleNamespace(name="video", size=5, storage=Mock(open=lambda *args: source)),
            range_header=None,
            content_type="video/mp4",
            content_disposition="inline",
        )
        task = asyncio.create_task(anext(aiter(response)))
        await asyncio.wait_for(started.wait(), timeout=2)
        task.cancel()
        await asyncio.sleep(0)
        self.assertFalse(source.closed)
        release.set()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(source.closed)
        self.assertEqual(len(source.threads), 1)
        self.assertEqual(len(source.reads), 1)

    async def test_daphne_pauses_until_transport_drains(self):
        await self.assert_daphne_pauses([(b"Content-Type", b"video/mp4")])

    async def test_daphne_pauses_for_public_images(self):
        await self.assert_daphne_pauses([
            (b"Content-Type", b"image/webp"),
            (b"Content-Disposition", b'inline; filename="cover.webp"'),
            (b"Cache-Control", b"public, max-age=31536000, immutable"),
        ])

    async def assert_daphne_pauses(self, headers):
        # Use Daphne's actual send callback shape so changes on upgrade are visible.
        request = Mock(spec=WebRequest)
        request.channel = Mock()
        paused = asyncio.Event()
        sent = []

        def write(message):
            if message.get("body"):
                producer, streaming = request.registerProducer.call_args.args
                self.assertTrue(streaming)
                producer.pauseProducing()
                paused.set()
            sent.append(message["type"])

        async def stream(scope, receive, send):
            await send({
                "type": "http.response.start",
                "status": 200,
                "headers": headers,
            })
            await send({"type": "http.response.body", "body": b"a", "more_body": True})
            await send({"type": "http.response.body"})

        request.handle_reply.side_effect = write
        server = Server(with_media_flow_control(stream), endpoints=["tcp:0"])
        server.connections = {request: {}}
        server.create_application(request, {"type": "http"})
        task = server.connections[request]["application_instance"]
        await asyncio.wait_for(paused.wait(), timeout=2)
        self.assertEqual(sent, ["http.response.start", "http.response.body"])
        request.registerProducer.call_args.args[0].resumeProducing()
        await asyncio.wait_for(task, timeout=2)
        self.assertEqual(len(sent), 3)
        request.unregisterProducer.assert_called_once()
