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
import psycopg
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
# One trip chat with every member online. Each member has a single socket.
FANOUT_MEMBERS = 20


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
        for i in range(4)
    ]
    day = date.today() + timedelta(days=7)
    for i in range(25):
        trip = create_trip(captain=accounts[0], name=f"Coast {i}" if i < 24 else "Mountain",
                           destination="Hue", start_date=day, end_date=day)
        # The BFF probe reads the same list as a separate traveler, so neither
        # probe exceeds the per-user trips_list rate.
        TripMember.objects.create(trip=trip, user=accounts[3], role=TripRole.MEMBER)
    for user in accounts[1:3]:
        TripMember.objects.create(trip=trip, user=user, role=TripRole.MEMBER)
    memory = TripMemoryVideo.objects.create(
        trip=trip, created_by=accounts[0], title="Sample", status=TripMemoryVideoStatus.READY,
        source_mode=TripMemoryVideoSourceMode.MANUAL, source_photo_count=5, music_key="life-of-riley",
    )
    memory.video_file.save("sample.mp4", ContentFile(VIDEO))
    # Fan-out members never log in. Their access tokens are minted in process.
    members = [
        create_completed_user(f"fan{i}@example.test", f"fan{i}", f"FAN{i:03}", password)
        for i in range(FANOUT_MEMBERS)
    ]
    group = create_trip(captain=members[0], name="Group", destination="Hue",
                        start_date=day, end_date=day)
    for user in members[1:]:
        TripMember.objects.create(trip=group, user=user, role=TripRole.MEMBER)
    return accounts, password, str(trip.id), str(memory.id), members, str(group.id)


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


class Postgres:
    """Sample database connections while the measured operations run.

    Sessions and transactions come from pg_stat_database. The probe's own
    statements are subtracted. Server backends flush their counters when they
    exit, which matches the default CONN_MAX_AGE=0. Treat both rates as
    approximate (about one session or transaction per run).
    """

    ACTIVE = ("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()"
              " AND backend_type = 'client backend' AND pid <> pg_backend_pid()")
    TOTALS = ("SELECT sessions, xact_commit + xact_rollback FROM pg_stat_database"
              " WHERE datname = current_database()")

    def __init__(self, params):
        self.params = params

    async def _query(self, conn, sql):
        self.statements += 1
        return await (await conn.execute(sql)).fetchone()

    async def start(self):
        self.statements = 0
        self.peak = 0
        self.conn = await psycopg.AsyncConnection.connect(**self.params, autocommit=True)
        await self._query(self.conn, "SELECT 1")
        await asyncio.sleep(1.1)  # Let this session's own counters flush first.
        self.statements = 0
        self.before = await self._query(self.conn, self.TOTALS)
        self.task = asyncio.create_task(self._poll())

    async def _poll(self):
        while True:
            (active,) = await self._query(self.conn, self.ACTIVE)
            self.peak = max(self.peak, active)
            await asyncio.sleep(0.02)

    async def stop(self, operations):
        self.task.cancel()
        try:
            await self.task
        except asyncio.CancelledError:
            pass
        await self.conn.close()
        await asyncio.sleep(0.5)
        async with await psycopg.AsyncConnection.connect(**self.params, autocommit=True) as conn:
            sessions, xacts = await (await conn.execute(self.TOTALS)).fetchone()
        sessions -= self.before[0]
        xacts -= self.before[1] + self.statements
        return {
            "pg_peak_connections": self.peak,
            "pg_sessions_per_op": round(sessions / operations, 2),
            "pg_xacts_per_op": round(xacts / operations, 2),
        }


async def sample(operation, warmup, samples, workers=1, probe=None):
    async def attempt():
        start = perf_counter()
        try:
            async with asyncio.timeout(6):
                first_body = await operation()
        except Exception:
            return None
        if isinstance(first_body, tuple):
            # The operation timed itself, excluding work after its end point.
            return first_body
        return perf_counter() - start, first_body

    async def batch(n):
        return await asyncio.gather(*(attempt() for _ in range(n)))

    require(warmup % workers == samples % workers == 0)
    for _ in range(warmup // workers):
        require(None not in await batch(workers))
    attempts = []
    if probe:
        await probe.start()
    start = perf_counter()
    for _ in range(samples // workers):
        attempts.extend(await batch(workers))
    elapsed = perf_counter() - start
    extra = await probe.stop(len(attempts)) if probe else {}
    successes = [result for result in attempts if result is not None]
    row = summary([d for d, _ in successes], elapsed, attempts.count(None), warmup, workers)
    row.update(extra)
    first = [t for _, t in successes if t is not None]
    if first:
        row["first_body_p50_ms"] = percentile(first, 0.5)
    return row


async def open_chat(client, web, api, user, trip):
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


async def chat(client, web, api, users, trip, warmup, samples):
    async def subscribe(user):
        return await open_chat(client, web, api, user, trip)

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


async def fanout(client, web, api, members, trip, warmup, samples, probe=None):
    """One member posts and every member's socket receives the message."""
    sockets = []
    try:
        async with asyncio.timeout(30):
            for member in members:
                sockets.append(await open_chat(client, web, api, member, trip))

        async def deliver():
            client_id = str(uuid4())
            start = perf_counter()
            arrivals = []

            async def receive(ws):
                # Match the client ID so receivers can start before the POST returns.
                while True:
                    event = json.loads(await ws.recv())
                    require(event["type"] == "chat.message" and event["trip_id"] == trip)
                    if event["message"]["client_message_id"] == client_id:
                        arrivals.append(perf_counter() - start)
                        return

            async with asyncio.TaskGroup() as group:
                for ws in sockets:
                    group.create_task(receive(ws))
                response = await client.post(
                    f"{web}/api/trips/{trip}/chat/messages", headers=members[0],
                    json={"content": "Meet at noon", "client_message_id": client_id},
                )
                require(response.status_code == 201)
            # Delivery ends at the last socket even if the POST response is slower.
            return max(arrivals), min(arrivals)

        return await sample(deliver, warmup, samples, probe=probe)
    finally:
        for ws in sockets:
            await ws.close()


async def network(fixture, web, api, warmup, samples, members, probe):
    accounts, password, trip, memory, _, group = fixture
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
            check_page(await client.get(web + "/api/trips" + QUERY, headers=users[3]))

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
        print("chat fan-out", file=sys.stderr)
        row = await fanout(client, web, api, members, group, warmup, samples, probe)
        row["first_delivery_p50_ms"] = row.pop("first_body_p50_ms", None)
        results[f"bff_chat_to_{len(members)}"] = row
        return results


def measure(profile, fixture, web, api):
    warmup, samples = (2, 4) if profile == "smoke" else (2, 20)
    results = {
        f"settlement_{len(amounts)}": settlement(expected, amounts, warmup, samples)
        for expected, amounts in CASES
    }
    results["paired_16"] = settlement(8, [1, -1] * 8, warmup, samples)
    results["reversed_18"] = settlement(9, [*range(1, 10), *range(-9, 0)], warmup, samples)
    from accounts.tokens import AccessToken
    from django.conf import settings

    accounts, *_, fans, _ = fixture
    count = queries(accounts[0])
    members = [{"Authorization": f"Bearer {AccessToken.for_user(user)}"} for user in fans]
    db = settings.DATABASES["default"]
    probe = Postgres(dict(host=db["HOST"], port=db["PORT"], dbname=db["NAME"], user=db["USER"],
                          password=db["PASSWORD"], connect_timeout=3))
    results.update(asyncio.run(network(fixture, web, api, warmup, samples, members, probe)))
    results["django_trips"]["sql_count"] = count
    return results
