from itertools import batched

from asgiref.sync import sync_to_async
from django.http import FileResponse, StreamingHttpResponse


class _ASGIChunkMixin:
    """Read bounded batches on the request worker, sending one chunk at a time."""

    asgi_batch_size = 1

    def __init__(self, source, **kwargs):
        self.source = source
        super().__init__(source, **kwargs)

    async def __aiter__(self):
        # Django's default ASGI fallback converts a sync iterator to a list.
        # Keep next() and close() on the same request worker so cancellation
        # during a read cannot close a file while that read is still running.
        chunks = iter(self.streaming_content)
        read = sync_to_async(next)
        try:
            # Wait for the first send before reading ahead on a new connection.
            first = await read(chunks, None)
            if first is None:
                return
            yield first
            del first

            batches = batched(chunks, self.asgi_batch_size)
            while batch := await read(batches, None):
                for chunk in batch:
                    yield chunk
                del batch  # Release the previous batch before fetching the next.
        finally:
            await sync_to_async(self.source.close)()


class MediaStreamingResponse(_ASGIChunkMixin, StreamingHttpResponse):
    """Stream a closable iterator, such as a video range or ZIP archive."""


class MediaFileResponse(_ASGIChunkMixin, FileResponse):
    """Keep FileResponse headers, block size and WSGI file wrapper support."""

    # Amortize worker dispatch across three 64 KiB reads under Django ASGI.
    asgi_batch_size = 3
