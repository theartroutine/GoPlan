"""Settings for the Django test step on disposable CI databases."""

import sys

from .settings import *

# Only speed up fixture passwords for the test command, never server processes.
if sys.argv[1:2] == ["test"]:
    PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]
