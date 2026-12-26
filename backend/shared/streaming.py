from asgiref.sync import sync_to_async
from django.http import FileResponse, StreamingHttpResponse


class _ASGIChunkMixin:
    """Pull one synchronous storage/ZIP chunk per ASGI iteration."""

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
            while (chunk := await read(chunks, None)) is not None:
                yield chunk
        finally:
            await sync_to_async(self.source.close)()


class MediaStreamingResponse(_ASGIChunkMixin, StreamingHttpResponse):
    """Stream a closable iterator, such as a video range or ZIP archive."""


class MediaFileResponse(_ASGIChunkMixin, FileResponse):
    """Keep FileResponse headers, block size and WSGI file wrapper support."""
