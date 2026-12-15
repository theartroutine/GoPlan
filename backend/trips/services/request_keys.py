from __future__ import annotations

import hashlib
import json


def request_digest(payload) -> str:
    """Fingerprint a create payload so a retry key can be checked against the original request."""
    encoded = json.dumps(payload, default=str, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()
