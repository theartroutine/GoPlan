"""Only loaded by the disposable browser stack."""

import os
from pathlib import Path

from configs.settings import *

if DATABASES["default"]["NAME"] != "goplan_e2e" or DATABASES["default"]["HOST"] != "127.0.0.1":
    raise RuntimeError("Use the disposable browser runner")

MEDIA_ROOT = Path(os.environ["TMPDIR"]) / "media"
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
TRIP_MEMORY_VIDEO_WIDTH = 320
TRIP_MEMORY_VIDEO_HEIGHT = 180
TRIP_MEMORY_VIDEO_FPS = 10
TRIP_MEMORY_SECONDS_PER_PHOTO = 2
TRIP_MEMORY_VIDEO_PRESET = "ultrafast"
