"""Inspect one upload from a temporary file in a resource-limited subprocess."""

import resource
import sys


def valid(stream, content_type):
    if content_type == "application/pdf":
        from pypdf import PdfReader

        reader = PdfReader(stream, strict=True)
        return not reader.is_encrypted and len(reader.pages) > 0

    from PIL import Image

    expected = {"image/jpeg": "JPEG", "image/png": "PNG"}[content_type]
    with Image.open(stream, formats=[expected]) as image:
        if image.width * image.height > 25_000_000 or getattr(image, "is_animated", False):
            return False
        image.verify()
    stream.seek(0)
    with Image.open(stream, formats=[expected]) as image:
        image.load()
    return True


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (384 << 20, 384 << 20))
    resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    sys.exit(0 if valid(sys.stdin.buffer, sys.argv[1]) else 1)
