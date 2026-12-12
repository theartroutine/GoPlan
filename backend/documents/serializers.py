import re
import subprocess
import sys
from pathlib import Path

from rest_framework import serializers
from rest_framework.exceptions import APIException

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024
TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}


class TooLarge(APIException):
    status_code = 413
    default_detail = "Upload one file up to 10 MiB."


class UploadSerializer(serializers.Serializer):
    file = serializers.FileField()
    activity_id = serializers.UUIDField(required=False)
    shared = serializers.BooleanField(default=False)

    def validate_file(self, file):
        if file.size > MAX_FILE_BYTES:
            raise TooLarge()
        suffix = Path(file.name).suffix.lower()
        if suffix not in TYPES or TYPES[suffix] != file.content_type:
            raise serializers.ValidationError("Choose a PDF, PNG or JPEG with a matching extension.")
        try:
            subprocess.run(
                [sys.executable, "-I", str(Path(__file__).with_name("validate_file.py")), file.content_type],
                env={}, stdin=file.file, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=True,
            )
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            raise serializers.ValidationError("Choose a readable PNG, JPEG or unlocked PDF.") from None
        file.seek(0)
        stem = re.sub(r"[^\w -]", "_", Path(file.name).stem)[:100].strip() or "document"
        file.name = stem + suffix
        return file


class VersionSerializer(serializers.Serializer):
    expected_version = serializers.IntegerField(min_value=1)


class SharingSerializer(VersionSerializer):
    shared = serializers.BooleanField()
