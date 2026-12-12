import asyncio
import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

import run
from report import render, signals
from scenarios import CASES, sample, summary


class BenchmarksTest(unittest.TestCase):
    def test_target_argument_rejected_before_startup(self):
        target = "https://not-a-fixture.invalid"
        with patch("sys.argv", ["run.py", "--target", target]), patch.object(run, "limit_resources") as start:
            with redirect_stderr(io.StringIO()) as output:
                self.assertEqual(run.main(), 2)
            start.assert_not_called()
            self.assertNotIn(target, output.getvalue())

    def test_profile_change_does_not_compare_timings(self):
        base = {"environment": {"revision": "test"}, "profile": "periodic", "schema": 1,
                "scenarios": {"read": summary([0.01], 0.01, 0, 1, 1)}}
        with redirect_stdout(io.StringIO()) as output:
            render(dict(base, profile="smoke"), base)
        self.assertIn("no baseline", output.getvalue())
        self.assertNotIn("Compared with", output.getvalue())

    def test_nearest_rank_and_wall_throughput(self):
        row = summary([0.001 * n for n in range(20, 0, -1)], 0.125, 1, 2, 2)
        self.assertEqual((row["p50_ms"], row["p95_ms"], row["ops_s"]), (10, 19, 160))
        self.assertEqual((row["samples"], row["errors"]), (20, 1))

    def test_excludes_warmup_and_failed_latencies(self):
        calls = 0

        async def request():
            nonlocal calls
            calls += 1
            if calls > 2:
                raise TimeoutError("private details")

        row = asyncio.run(sample(request, 2, 4, 2))
        self.assertEqual(calls, 6)
        self.assertEqual((row["samples"], row["errors"], row["p95_ms"]), (0, 4, None))
        self.assertNotIn("private", str(row))
        self.assertEqual(signals(row, None), "errors")

    def test_single_socket_warmup_stays_serial(self):
        active = 0

        async def receive():
            nonlocal active
            active += 1
            self.assertEqual(active, 1)
            await asyncio.sleep(0)
            active -= 1

        row = asyncio.run(sample(receive, 2, 4))
        self.assertEqual(row["samples"], 4)

    def test_variation_and_regression(self):
        base = dict(p50_ms=10, sql_count=4, errors=0)
        self.assertEqual(signals(dict(base, p50_ms=12), base), "")
        self.assertEqual(signals(dict(base, p50_ms=14), base), "repeat to confirm")
        self.assertEqual(signals(dict(base, sql_count=5), base), "SQL increased")
        self.assertEqual(signals(dict(base, p50_ms=0.6), dict(base, p50_ms=0.2)), "")

    def test_nonzero_balances_at_algorithm_boundary(self):
        self.assertEqual([len(values) for _, values in CASES], [8, 14, 16, 18])
        for _, values in CASES:
            self.assertNotIn(0, values)
            self.assertEqual(sum(values), 0)
            self.assertNotEqual(sorted(values), sorted(-n for n in values))


class ChatTest(unittest.IsolatedAsyncioTestCase):
    async def test_last_reconnect_failure_and_one_lost_delivery_stay_isolated(self):
        from unittest.mock import AsyncMock
        import json
        import httpx
        from scenarios import chat

        sockets = {}
        tickets = posts = 0

        async def connect(*args, subprotocols, **kwargs):
            ws = AsyncMock()
            user = subprotocols[1]
            sockets[user] = ws
            ws.inbox = asyncio.Queue()
            ws.inbox.put_nowait(json.dumps({"type": "chat.subscribed", "trip_id": "trip"}))
            async def receive():
                if ws.inbox.empty():
                    raise TimeoutError()
                return ws.inbox.get_nowait()

            ws.recv.side_effect = receive
            ws.close.side_effect = lambda: sockets.pop(user, None)
            return ws

        def handle(request):
            nonlocal tickets, posts
            if request.url.path.endswith("ws-ticket"):
                tickets += 1
                if tickets == 5:
                    return httpx.Response(503)
                return httpx.Response(200, json={"ticket": request.headers["user"]})
            posts += 1
            event = {"type": "chat.message", "trip_id": "trip", "message": {"id": posts}}
            for user, ws in sockets.items():
                if posts != 3 or user != "a":
                    ws.inbox.put_nowait(json.dumps(event))
            return httpx.Response(201, json=event)

        users = [{"user": name} for name in "abc"]
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            with patch("scenarios.connect", connect):
                result = await chat(client, "http://127.0.0.1", "http://127.0.0.1", users, "trip", 2, 4)
        self.assertEqual(result["ws_reconnect"]["errors"], 1)
        self.assertEqual(result["bff_chat_to_two"]["errors"], 1)
        self.assertEqual(result["bff_chat_to_two"]["samples"], 3)
