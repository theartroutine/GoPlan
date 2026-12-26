"""Bridge Daphne's synchronous HTTP writes to Twisted's producer flow control."""

import asyncio
from functools import partial

from daphne.http_protocol import WebRequest


class _MediaProducer:
    def __init__(self):
        self.ready = asyncio.Event()
        self.ready.set()

    def pauseProducing(self):
        self.ready.clear()

    def resumeProducing(self):
        self.ready.set()

    def stopProducing(self):
        # Django's http.disconnect listener cancels the send task.
        self.ready.clear()


def with_media_flow_control(application):
    async def http(scope, receive, send):
        # Daphne 4.1 passes partial(Server.handle_reply, WebRequest). Its send()
        # returns immediately even if the socket is full. Other ASGI servers
        # provide their own send semantics and need no Twisted integration.
        if not (isinstance(send, partial) and send.args and isinstance(send.args[0], WebRequest)):
            return await application(scope, receive, send)

        request = send.args[0]
        producer = None

        def unregister():
            nonlocal producer
            if producer is not None and getattr(request, "channel", None) is not None:
                request.unregisterProducer()
            producer = None

        async def send_chunk(message):
            nonlocal producer
            if message["type"] == "http.response.start":
                headers = {name.lower(): value for name, value in message["headers"]}
                content_type = headers.get(b"content-type")
                image = content_type in (b"image/webp", b"image/png", b"image/jpeg")
                attachment = headers.get(b"content-disposition", b"").startswith(b"attachment")
                public_image = image and headers.get(b"cache-control", b"").startswith(b"public,")
                if (
                    content_type in (b"video/mp4", b"application/zip")
                    or (attachment and (image or content_type == b"application/pdf"))
                    or public_image
                ):
                    if request.channel is not None:
                        producer = _MediaProducer()
                        request.registerProducer(producer, True)
            elif not message.get("more_body"):
                # Twisted expects the producer detached before Request.finish().
                unregister()
            await send(message)
            if producer is not None:
                await producer.ready.wait()

        try:
            await application(scope, receive, send_chunk)
        finally:
            unregister()

    return http
