import asyncio
import json
from datetime import timedelta
from io import StringIO
from threading import Event
from unittest.mock import patch

from django.core.management import call_command
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from memories.memory_video_services import memory_render_summary
from memories.models import TripMemoryVideo
from test_helpers import create_verified_user
from trips.models import Trip


class ProbeTests(SimpleTestCase):
    def test_liveness_needs_no_dependencies_and_probes_are_read_only(self):
        response = self.client.get("/health/live/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(self.client.head("/health/live/").content, b"")
        for path in ("/health/live/", "/health/ready/"):
            self.assertEqual(self.client.post(path).status_code, 405)

    @override_settings(REDIS_CACHE_URL="cache", REDIS_URL="channels")
    @patch("configs.health.check_redis")
    @patch("configs.health.check_database")
    async def test_readiness_fails_closed_and_recovers(self, database, redis):
        database.side_effect = [OSError("private-db"), None, None]
        redis.side_effect = [None, OSError("private-redis"), None, None]
        with self.assertLogs("goplan.http", level="WARNING") as logs:
            for status in (503, 503, 200):
                response = await self.async_client.get("/health/ready/")
                self.assertEqual(response.status_code, status)
                self.assertIn("no-store", response["Cache-Control"])
                self.assertEqual(response.json(), {"status": "ok" if status == 200 else "unavailable"})
        failures = [record for record in logs.records if record.msg == "readiness_failed"]
        self.assertEqual([record.dependency for record in failures], ["postgresql", "redis_channels"])
        self.assertNotIn("private", str([vars(record) for record in logs.records]))
        self.assertEqual(
            [args.args[0] for args in redis.await_args_list],
            ["cache", "channels", "cache", "channels"],
        )

    @patch("configs.health.READY_TIMEOUT", 0.02)
    async def test_readiness_deadline(self):
        async def stalled():
            await asyncio.sleep(60)

        with patch("configs.health.check_database", stalled):
            async with asyncio.timeout(1):
                response = await self.async_client.head("/health/ready/")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.content, b"")

    def test_request_log_has_timing_and_status_without_request_data(self):
        with self.assertLogs("goplan.http", level="INFO") as logs:
            response = self.client.get(
                "/api/trips/00000000-0000-0000-0000-000000000001/photos?token=private",
                HTTP_AUTHORIZATION="Bearer private",
                HTTP_COOKIE="secret=private",
            )
            self.client.get("/unmatched/private")
        self.assertEqual(response.status_code, 401)
        first, second = logs.records
        self.assertEqual(first.status, 401)
        self.assertEqual(first.method, "GET")
        self.assertIn("trip-photos", first.route)
        self.assertGreaterEqual(first.duration_ms, 0)
        self.assertEqual(second.status, 404)
        self.assertEqual(second.route, "unmatched")
        for record in logs.records:
            self.assertNotIn("private", str(vars(record)))
            self.assertNotIn("00000000", str(vars(record)))


class ServiceHealthTests(SimpleTestCase):
    command = "api.management.commands.service_health"

    def report(self):
        output = StringIO()
        call_command("service_health", stdout=output)
        self.assertNotIn("private", output.getvalue())
        return json.loads(output.getvalue())

    def test_broker_stall_preserves_other_results(self):
        release = Event()
        self.addCleanup(release.set)

        def late_reply(queues):
            release.wait(2)
            return dict.fromkeys(queues, 1)

        with (
            patch(f"{self.command}.SNAPSHOT_TIMEOUT", 0.1),
            patch(f"{self.command}.queue_depths", return_value={"celery": 0, "memory_render": 0}),
            patch(f"{self.command}.subscriptions", side_effect=late_reply),
            patch(f"{self.command}.media_counts", side_effect=OSError("private-db")),
        ):
            report = self.report()
            self.assertEqual(report["broker"], "available")
            self.assertIsNone(report["media"])
            self.assertIsNone(report["queues"]["memory_render"]["responding_consumers"])

    def test_idle_and_uncovered_queues_are_distinct_from_no_replies(self):
        with (
            patch(f"{self.command}.Redis.from_url") as connect,
            patch(f"{self.command}.celery_app.control.broadcast") as broadcast,
            patch(f"{self.command}.media_counts", return_value={"failed": 2}),
        ):
            broker = connect.return_value.__enter__.return_value
            broker.llen.side_effect = lambda key: 3 if key == "memory_render" else 0
            broadcast.return_value = [{"private-host": [{"name": "celery"}]}]
            report = self.report()
            inspection = broadcast.call_args.kwargs.get("connection")
            self.assertIsNotNone(inspection)
            self.assertIs(inspection.transport_options["ack_emulation"], False)
            self.assertEqual(report["queues"]["celery"], {"pending": 0, "responding_consumers": 1})
            self.assertEqual(report["queues"]["memory_render"], {"pending": 3, "responding_consumers": 0})
            broadcast.return_value = []
            self.assertIsNone(self.report()["queues"]["celery"]["responding_consumers"])
            connect.side_effect = OSError("private-credentials")
            broadcast.side_effect = TimeoutError("private-host")
            report = self.report()
            self.assertEqual(report["broker"], "unavailable")
            self.assertIsNone(report["queues"]["celery"]["pending"])
            self.assertEqual(report["media"], {"failed": 2})


class DatabaseHealthTests(TestCase):
    @patch("configs.health.check_redis")
    async def test_readiness_queries_the_configured_postgres_database(self, redis):
        response = await self.async_client.get("/health/ready/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(redis.await_count, 2)

    def test_snapshot_uses_recovery_deadlines_without_requeueing(self):
        trip = Trip.objects.create(
            name="Trip", created_by=create_verified_user(), destination="Da Nang",
            start_date="2026-06-01", end_date="2026-06-05",
        )
        started = timezone.now() - timedelta(minutes=16)
        for status, photos in (("queued", 5), ("failed", 5), ("rendering", 5), ("rendering", 50)):
            TripMemoryVideo.objects.create(
                trip=trip, status=status, source_mode="auto", music_key="test",
                source_photo_count=photos, render_started_at=started if status == "rendering" else None,
                render_error_message="private",
            )
        summary = memory_render_summary()
        self.assertGreaterEqual(summary.pop("oldest_queued_seconds"), 0)
        self.assertEqual(summary, {"queued": 1, "failed": 1, "rendering": 2, "overdue": 1})
        self.assertEqual(TripMemoryVideo.objects.filter(status="rendering").count(), 2)
