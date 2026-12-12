"""Operator-only snapshot. Inspect subscriptions, never task arguments."""

import json
from queue import Empty, Queue
from threading import Thread
from time import monotonic

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import connection, transaction
from kombu.transport.redis import Channel
from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry

from configs import celery_app
from memories.memory_video_services import memory_render_summary

SNAPSHOT_TIMEOUT = 4


def queue_depths(queues):
    with Redis.from_url(
        settings.CELERY_BROKER_URL,
        socket_timeout=1,
        socket_connect_timeout=1,
        retry=Retry(NoBackoff(), 0),
    ) as broker:
        # Kombu stores each priority bucket in a separate Redis list.
        return {
            name: sum(
                broker.llen(f"{name}{Channel.sep}{priority}" if priority else name)
                for priority in Channel.priority_steps
            )
            for name in queues
        }


def subscriptions(queues):
    # A Redis reply consumer can otherwise requeue expired, unacknowledged
    # tasks while waiting for replies. Keep that recovery on the workers.
    with celery_app.connection_for_write(transport_options={"ack_emulation": False}) as conn:
        replies = celery_app.control.broadcast(
            "active_queues", reply=True, timeout=1, connection=conn,
        )
    workers = [
        {queue["name"] for queue in bindings}
        for reply in replies
        for bindings in reply.values()
        if isinstance(bindings, list)
    ]
    if workers:
        return {name: sum(name in worker for worker in workers) for name in queues}


def media_counts():
    try:
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute("SET LOCAL statement_timeout = '2s'")
            return memory_render_summary()
    finally:
        connection.close()


def snapshot(queues):
    # Celery's reply timeout doesn't bound broker connection retries. Give
    # this one-shot CLI a wall-clock deadline, retaining partial results.
    results = Queue()

    def collect(key, check, *args):
        try:
            value = check(*args)
        except Exception:
            value = None
        results.put((key, value))

    deadline = monotonic() + SNAPSHOT_TIMEOUT
    data = {}
    checks = (
        ("depth", queue_depths, queues),
        ("consumers", subscriptions, queues),
        ("media", media_counts),
    )
    for args in checks:
        Thread(target=collect, args=args, daemon=True).start()
    for _ in checks:
        try:
            key, value = results.get(timeout=max(0, deadline - monotonic()))
        except Empty:
            break
        data[key] = value
    return data


class Command(BaseCommand):
    help = "Report Celery queue coverage, pending messages and memory video counts as JSON."

    def handle(self, **options):
        queues = (celery_app.conf.task_default_queue, settings.TRIP_MEMORY_RENDER_QUEUE)
        data = snapshot(queues)
        depths = data.get("depth")
        consumers = data.get("consumers")
        return json.dumps({
            "broker": "available" if depths else "unavailable",
            "queues": {
                name: {
                    "pending": depths[name] if depths else None,
                    "responding_consumers": consumers[name] if consumers else None,
                }
                for name in queues
            },
            "media": data.get("media"),
        })
