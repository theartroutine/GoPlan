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


class FanoutTest(unittest.IsolatedAsyncioTestCase):
    async def test_every_socket_must_receive_its_own_message(self):
        import json
        import httpx
        from unittest.mock import AsyncMock
        from scenarios import fanout

        sockets = []
        posts = 0

        async def connect(*args, subprotocols, **kwargs):
            ws = AsyncMock()
            ws.inbox = asyncio.Queue()
            ws.inbox.put_nowait(json.dumps({"type": "chat.subscribed", "trip_id": "trip"}))

            async def receive():
                return await asyncio.wait_for(ws.inbox.get(), 0.2)

            ws.recv.side_effect = receive
            sockets.append(ws)
            return ws

        def handle(request):
            nonlocal posts
            if request.url.path.endswith("ws-ticket"):
                return httpx.Response(200, json={"ticket": "t"})
            posts += 1
            sent = json.loads(request.content)
            stale = {"type": "chat.message", "trip_id": "trip", "message": {"client_message_id": "old"}}
            event = {"type": "chat.message", "trip_id": "trip", "message": sent}
            for index, ws in enumerate(sockets):
                ws.inbox.put_nowait(json.dumps(stale))
                if posts != 4 or index != 2:
                    ws.inbox.put_nowait(json.dumps(event))
            return httpx.Response(201, json={"message": sent})

        class Probe:
            calls = []

            async def start(self):
                self.calls.append(("start", posts))

            async def stop(self, operations):
                self.calls.append(("stop", posts, operations))
                return {"pg_peak_connections": 1}

        members = [{"user": str(n)} for n in range(3)]
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            with patch("scenarios.connect", connect):
                row = await fanout(client, "http://127.0.0.1", "http://127.0.0.1", members, "trip", 2, 4, Probe())
        self.assertEqual((row["samples"], row["errors"]), (3, 1))
        self.assertEqual(Probe.calls, [("start", 2), ("stop", 6, 4)])
        self.assertEqual(row["pg_peak_connections"], 1)
        self.assertLessEqual(row["first_body_p50_ms"], row["p50_ms"])
        self.assertTrue(all(ws.close.await_count == 1 for ws in sockets))

    def test_report_flags_extra_transactions_and_describes_fanout(self):
        row = dict(summary([0.05], 0.05, 0, 2, 1), first_delivery_p50_ms=12.5,
                   pg_peak_connections=2, pg_sessions_per_op=41.0, pg_xacts_per_op=101.0)
        self.assertEqual(signals(dict(row, pg_xacts_per_op=101.9), row), "")
        self.assertEqual(signals(dict(row, pg_xacts_per_op=121.0), row), "SQL increased")
        current = {"environment": {"revision": "test"}, "profile": "periodic", "schema": 2,
                   "scenarios": {"bff_chat_to_20": row}}
        with redirect_stdout(io.StringIO()) as output:
            render(current)
        self.assertIn("about 41.0 new sessions and 101.0 transactions", output.getvalue())

    async def test_delivery_time_ends_at_last_socket_not_post_response(self):
        import json
        import httpx
        from unittest.mock import AsyncMock
        from scenarios import fanout

        sockets = []

        async def connect(*args, **kwargs):
            ws = AsyncMock()
            ws.inbox = asyncio.Queue()
            ws.inbox.put_nowait(json.dumps({"type": "chat.subscribed", "trip_id": "trip"}))

            async def receive():
                return await ws.inbox.get()

            ws.recv.side_effect = receive
            sockets.append(ws)
            return ws

        async def handle(request):
            if request.url.path.endswith("ws-ticket"):
                return httpx.Response(200, json={"ticket": "t"})
            sent = json.loads(request.content)
            for ws in sockets:
                ws.inbox.put_nowait(json.dumps({"type": "chat.message", "trip_id": "trip", "message": sent}))
            await asyncio.sleep(0.3)  # A slow 201 after every socket has the message.
            return httpx.Response(201, json={"message": sent})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            with patch("scenarios.connect", connect):
                row = await fanout(client, "http://x", "http://x", [{}, {}], "trip", 0, 2)
        self.assertEqual(row["errors"], 0)
        self.assertLess(row["p95_ms"], 200)
