"""Only opaque delivery IDs cross the broker. The scheduler recovers lost work."""

import logging
from datetime import timedelta

import httpx
from celery import shared_task
from django.db.models import F
from django.utils import timezone

from notifications import push
from notifications.models import PushDelivery, PushDevice
from notifications.services import push_eligible

logger = logging.getLogger(__name__)
MAX_AGE = timedelta(minutes=10)
MAX_ATTEMPTS = 3


def dispatch_push():
    now = timezone.now()
    expired = PushDevice.objects.filter(expires_at__lte=now).values("pk")[:100]
    PushDevice.objects.filter(pk__in=expired).delete()
    stale = PushDelivery.objects.filter(
        notification__created_at__lt=now - MAX_AGE,
    ).values("pk")[:500]
    PushDelivery.objects.filter(pk__in=stale).delete()
    if not push.application_key():
        return
    due = PushDelivery.objects.filter(
        due_at__lte=now, attempts__lt=MAX_ATTEMPTS,
    ).order_by("due_at").values_list("pk", flat=True)[:100]
    for pk in due:
        deliver_push.apply_async(args=[str(pk)], expires=60, retry=False)


@shared_task(ignore_result=True, soft_time_limit=12, time_limit=15)
def deliver_push(delivery_id):
    # A duplicate task cannot claim a live attempt. Release DB locks before I/O.
    now = timezone.now()
    rows = PushDelivery.objects.filter(pk=delivery_id)
    if not rows.filter(due_at__lte=now, attempts__lt=MAX_ATTEMPTS).update(
        due_at=now + timedelta(minutes=1), attempts=F("attempts") + 1,
    ):
        return
    delivery = rows.select_related("notification", "device__user").first()
    if not delivery:
        return
    key = push.application_key()
    if (key and delivery.notification.created_at >= now - MAX_AGE
            and push_eligible(delivery.notification, delivery.device)):
        try:
            status = push.send(delivery, key)
        except (httpx.TimeoutException, httpx.NetworkError):
            status = 503
        except Exception:
            # Transport and encryption errors can contain endpoints or keys.
            logger.warning("Web Push rejected a delivery.")
            status = 400
        if status in (404, 410):
            PushDevice.objects.filter(
                pk=delivery.device_id, endpoint_hash=delivery.device.endpoint_hash,
            ).delete()
        elif status in (408, 429) or 500 <= status < 600:
            if delivery.attempts < MAX_ATTEMPTS:
                return
    rows.delete()
