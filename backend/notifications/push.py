"""Web Push device ownership and provider boundary. Never log request material."""

import base64
import hashlib
import json
import re
from datetime import timedelta
from urllib.parse import urlsplit

import httpx
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone
from py_vapid import Vapid
from pywebpush import WebPusher

from notifications.models import NotificationType, PushDelivery, PushDevice

# Accept only known Web Push resources. No ports, credentials, escaped path
# components, query strings, fragments or arbitrary subdomains.
DESTINATION = re.compile(
    r"https://(?:fcm\.googleapis\.com/(?:fcm|wp)/send/"
    r"|updates\.push\.services\.mozilla\.com/wpush/v[12]/"
    r"|web\.push\.apple\.com/)[A-Za-z0-9_:=\-]{16,1800}"
)


def application_key():
    if not re.fullmatch(r"mailto:[^@\s]+@[\w-]+(?:\.[\w-]+)+", settings.WEB_PUSH_SUBJECT):
        return None
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", settings.WEB_PUSH_PRIVATE_KEY):
        return None
    try:
        return Vapid.from_string(settings.WEB_PUSH_PRIVATE_KEY)
    except ValueError:
        return None


def public_key():
    key = application_key()
    if not key:
        return None
    raw = key.public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
    )
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _cipher():
    secret = hashlib.sha256(b"goplan.push.v1:" + settings.SECRET_KEY.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(secret))


def subscribe(user, *, account_id, endpoint, keys, device_id=None):
    if account_id != user.pk or not user.is_profile_completed or not user.email_verified:
        return None
    digest = hashlib.sha256(endpoint.encode()).hexdigest()
    sealed = _cipher().encrypt(json.dumps({"endpoint": endpoint, "keys": keys}).encode())
    now = timezone.now()
    try:
        with transaction.atomic():
            # Serialize quota checks for simultaneous tabs. The unique digest
            # also prevents another account from taking over an endpoint.
            get_user_model().objects.select_for_update().get(pk=user.pk)
            devices = PushDevice.objects.filter(user=user)
            locked = devices.select_for_update()
            devices.filter(expires_at__lte=now).delete()
            if device_id:
                device = locked.filter(pk=device_id, auth_version=user.auth_version).first()
                if not device:
                    return None
            else:
                device = locked.filter(endpoint_hash=digest).first()
                if not device:
                    if devices.count() >= 8:
                        return None
                    device = PushDevice(user=user)
            device.auth_version = user.auth_version
            device.endpoint_hash = digest
            device.encrypted_subscription = sealed
            device.expires_at = now + timedelta(days=30)
            device.save()
            return device
    except IntegrityError:
        return None


def stage_push(notification):
    if notification.type not in (
        NotificationType.TRIP_INVITATION, NotificationType.TRIP_TIMELINE_REMINDER,
    ) or not application_key():
        return

    now = timezone.now()
    devices = PushDevice.objects.filter(
        user_id=notification.recipient_id, expires_at__gt=now,
    ).values_list("pk", flat=True)[:8]
    PushDelivery.objects.bulk_create([
        PushDelivery(notification=notification, device_id=pk, due_at=now)
        for pk in devices
    ], ignore_conflicts=True)


def send(delivery, key):
    subscription = json.loads(_cipher().decrypt(bytes(delivery.device.encrypted_subscription)))
    endpoint = subscription["endpoint"]
    if not DESTINATION.fullmatch(endpoint):
        return 400
    data = json.dumps({"device": str(delivery.device_id), "event": str(delivery.notification_id)})
    encrypted = WebPusher(subscription).encode(data.encode(), "aes128gcm")
    headers = key.sign({
        "aud": "https://" + urlsplit(endpoint).netloc,
        "sub": settings.WEB_PUSH_SUBJECT,
        "exp": int(timezone.now().timestamp()) + 3600,
    })
    headers.update({
        "TTL": "300", "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm", "Topic": delivery.pk.hex,
    })
    # Never follow a provider redirect or consume/log a provider response body.
    with httpx.stream(
        "POST", endpoint, content=encrypted["body"], headers=headers,
        follow_redirects=False, trust_env=False, timeout=5, verify=True,
    ) as response:
        return response.status_code
