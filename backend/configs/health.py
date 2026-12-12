"""Internal ASGI probes. Never return dependency details to the caller."""

import asyncio
import logging

import psycopg
from django.conf import settings
from django.db import connection
from django.http import JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_safe
from psycopg import generators, pq, waiting
from redis.asyncio import Redis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff

logger = logging.getLogger("goplan.http")
READY_TIMEOUT = 2


async def check_database():
    params = connection.get_connection_params()
    params.pop("cursor_factory", None)
    db = await psycopg.AsyncConnection.connect(**params, autocommit=True)
    try:
        # A normal execute() waits for server cancellation on timeout. Discard
        # this dedicated connection instead, even if the server stops replying.
        pg = db.pgconn
        pg.send_query(b"SELECT 1")
        result, = await waiting.wait_async(generators.execute(pg), pg.socket)
        if result.status != pq.ExecStatus.TUPLES_OK or result.get_value(0, 0) != b"1":
            raise ConnectionError
    finally:
        await db.close()


async def check_redis(url):
    async with Redis.from_url(
        url, socket_connect_timeout=1, socket_timeout=1, retry=Retry(NoBackoff(), 0)
    ) as client:
        if not await client.ping():
            raise ConnectionError


@never_cache
@require_safe
async def live(request):
    return JsonResponse({"status": "ok"})


@never_cache
@require_safe
async def ready(request):
    dependency = "postgresql"
    try:
        async with asyncio.timeout(READY_TIMEOUT):
            await check_database()
            dependency = "redis_cache"
            await check_redis(settings.REDIS_CACHE_URL)
            dependency = "redis_channels"
            await check_redis(settings.REDIS_URL)
    except Exception:
        logger.warning("readiness_failed", extra={"dependency": dependency})
        return JsonResponse({"status": "unavailable"}, status=503)
    return JsonResponse({"status": "ok"})
