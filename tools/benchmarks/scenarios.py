"""Fixed fixtures, component probes and real loopback requests."""

import asyncio
import json
import math
import secrets
import sys
from datetime import date, timedelta
from decimal import Decimal
from random import Random
from time import perf_counter
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

# Non-pair inputs exercise the partition search through 16, then the fallback.
CASES = [
    (5, [1, 1, 2, 2, 3, -2, -3, -4]),
    (10, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, -12, -8, -6, -4]),
    (11, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, -15, -8, -6, -4, -2]),
    (16, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 7, -15, -8, -6, -4, -2, -7]),
]
MIB = 1024**2
VIDEO = Random(94).randbytes(2 * MIB)
RANGE = f"bytes=17-{MIB + 33}"
QUERY = "?q=Coast"


def require(condition):
    if not condition:
        raise ValueError("Unexpected result")


def seed():
    from django.core.files.base import ContentFile
    from memories.models import TripMemoryVideo, TripMemoryVideoSourceMode, TripMemoryVideoStatus
    from test_helpers import create_completed_user
    from trips.models import TripMember, TripRole
    from trips.services import create_trip

    password = secrets.token_hex(18)
    accounts = [
        create_completed_user(f"user{i}@example.test", f"user{i}", f"BEN00{i}", password)
        for i in range(3)
    ]
    day = date.today() + timedelta(days=7)
    for i in range(25):
        trip = create_trip(captain=accounts[0], name=f"Coast {i}" if i < 24 else "Mountain",
                           destination="Hue", start_date=day, end_date=day)
    for user in accounts[1:]:
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)
    memory = TripMemoryVideo.objects.create(
        trip=trip, created_by=accounts[0], title="Sample", status=TripMemoryVideoStatus.READY,
        source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_count=5, music_key="life-of-riley",
    )
    memory.video_file.save("sample.mp4", ContentFile(VIDEO))
    return accounts, password, str(trip.id), str(memory.id)


def check_page(response):
    require(response.status_code == 200)
    data = response.json()
    require(data["next"] and len(data["results"]) == 20)
    require(all(row["name"].startswith("Coast ") for row in data["results"]))


def queries(captain):
    from accounts.tokens import AccessToken
    from django.db import connection
    from django.test import Client
    from django.test.utils import CaptureQueriesContext

    client = Client(HTTP_HOST="127.0.0.1", HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(captain)}")
    counts = []
    for _ in range(3):
        with CaptureQueriesContext(connection) as captured:
            check_page(client.get("/api/trips/" + QUERY))
        counts.append(len(captured))
    require(counts[1] == counts[2] > 0)
    return counts[2]


def percentile(durations, fraction):
    if durations:
        return round(1000 * sorted(durations)[math.ceil(len(durations) * fraction) - 1], 5)


def summary(durations, seconds, errors, warmup, workers):
    return {
        "warmup": warmup, "workers": workers, "samples": len(durations), "errors": errors,
        "p50_ms": percentile(durations, 0.5), "p95_ms": percentile(durations, 0.95),
        "ops_s": round(len(durations) / seconds, 2),
    }


def settlement(expected, amounts, warmup, samples):
    from expenses.services import build_settlement_transfers

    balances = {f"u{i:02}": Decimal(amount) for i, amount in enumerate(amounts)}
    durations = []
    for _ in range(warmup + samples):
        start = perf_counter()
        transfers = build_settlement_transfers(balances)
        durations.append(perf_counter() - start)
        remaining = balances.copy()
        require(len(transfers) == expected)
        for row in transfers:
            require(row["amount"] > 0)
            remaining[row["payer"]] += row["amount"]
            remaining[row["recipient"]] -= row["amount"]
        require(not any(remaining.values()))
    return summary(durations[warmup:], sum(durations[warmup:]), 0, warmup, 1)


async def sample(operation, warmup, samples, workers=1):
    async def attempt():
        start = perf_counter()
        try:
            async with asyncio.timeout(6):
                first_body = await operation()
        except Exception:
            return None
        return perf_counter() - start, first_body

    async def batch(n):
        return await asyncio.gather(*(attempt() for _ in range(n)))

    require(warmup % workers == samples % workers == 0)
    for _ in range(warmup // workers):
        require(None not in await batch(workers))
    attempts = []
    start = perf_counter()
    for _ in range(samples // workers):
        attempts.extend(await batch(workers))
    elapsed = perf_counter() - start
    successes = [result for result in attempts if result is not None]
    row = summary([d for d, _ in successes], elapsed, attempts.count(None), warmup, workers)
    first = [t for _, t in successes if t is not None]
    if first:
        row["first_body_p50_ms"] = percentile(first, 0.5)
    return row


async def chat(client, web, api, users, trip, warmup, samples):
    async def subscribe(user):
        response = await client.post(web + "/api/realtime/ws-ticket", headers=user)
        ticket = response.raise_for_status().json()["ticket"]
        ws = await connect(api.replace("http:", "ws:") + "/ws/realtime", origin=web,
                           subprotocols=["goplan.realtime.v1", ticket], proxy=None,
                           open_timeout=3, close_timeout=1, max_size=65536)
        try:
            await ws.send(json.dumps({"type": "chat.subscribe", "trip_id": trip}))
            require(json.loads(await ws.recv()) == {"type": "chat.subscribed", "trip_id": trip})
            return ws
        except BaseException:
            await ws.close()
            raise

    async with asyncio.timeout(10):
        sockets = [await subscribe(user) for user in users[:2]]

    async def reconnect():
        await sockets[0].close()
        sockets[0] = await subscribe(users[0])

    async def fanout():
        response = await client.post(
            f"{web}/api/trips/{trip}/chat/messages", headers=users[2],
            json={"content": "Meet at noon", "client_message_id": str(uuid4())},
        )
        require(response.status_code == 201)
        message_id = response.json()["message"]["id"]

        async def receive(ws):
            # A late delivery from a timed-out POST cannot satisfy the next sample.
            while True:
                event = json.loads(await ws.recv())
                require(event["type"] == "chat.message" and event["trip_id"] == trip)
                if event["message"]["id"] == message_id:
                    return

        async with asyncio.TaskGroup() as group:
            for ws in sockets:
                group.create_task(receive(ws))

    try:
        reconnects = await sample(reconnect, 1, 6 if samples == 20 else 2)
        if reconnects["errors"]:
            # Re-establish a known subscription outside both timers.
            try:
                async with asyncio.timeout(6):
                    await reconnect()
            except Exception:
                print("Fan-out skipped after failed recovery", file=sys.stderr)
                return {"ws_reconnect": reconnects}
        delivery = await sample(fanout, warmup, samples)
        return {"ws_reconnect": reconnects, "bff_chat_to_two": delivery}
    finally:
        for ws in sockets:
            await ws.close()


async def network(fixture, web, api, warmup, samples):
    accounts, password, trip, memory = fixture
    async with httpx.AsyncClient(trust_env=False, timeout=5, limits=httpx.Limits(max_connections=2)) as client:
        users = []
        for account in accounts:
            login = await client.post(web + "/api/auth/login", json={"email": account.email, "password": password})
            token = login.raise_for_status().json()["access_token"]
            client.cookies.clear()
            users.append({"Authorization": f"Bearer {token}"})

        async def django():
            check_page(await client.get(api + "/api/trips/" + QUERY, headers=users[0]))

        async def bff():
            check_page(await client.get(web + "/api/trips" + QUERY, headers=users[0]))

        video = f"{web}/api/trips/{trip}/memories/{memory}/video"
        invalid = await client.get(video, headers={**users[1], "Range": "bytes=9999999-"})
        require(invalid.status_code == 416)

        async def stream():
            start = perf_counter()
            async with client.stream("GET", video, headers={**users[1], "Range": RANGE}) as response:
                require(response.status_code == 206)
                require(response.headers["content-range"] == f"bytes 17-{MIB + 33}/{len(VIDEO)}")
                body = response.aiter_bytes()
                data = bytearray(await anext(body))
                first = perf_counter() - start
                async for chunk in body:
                    data.extend(chunk)
                require(data == VIDEO[17:MIB + 34])
                return first

        results = {}
        for name, operation in (("django_trips", django), ("bff_trips", bff), ("bff_video_range", stream)):
            print(name, file=sys.stderr)
            results[name] = await sample(operation, warmup, samples, 2)
        print("chat", file=sys.stderr)
        results.update(await chat(client, web, api, users, trip, warmup, samples))
        return results


def measure(profile, fixture, web, api):
    warmup, samples = (2, 4) if profile == "smoke" else (2, 20)
    results = {
        f"settlement_{len(amounts)}": settlement(expected, amounts, warmup, samples)
        for expected, amounts in CASES
    }
    results["paired_16"] = settlement(8, [1, -1] * 8, warmup, samples)
    results["reversed_18"] = settlement(9, [*range(1, 10), *range(-9, 0)], warmup, samples)
    accounts, *_ = fixture
    count = queries(accounts[0])
    results.update(asyncio.run(network(fixture, web, api, warmup, samples)))
    results["django_trips"]["sql_count"] = count
    return results
