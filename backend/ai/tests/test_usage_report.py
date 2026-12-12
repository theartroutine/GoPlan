import json
from datetime import UTC, datetime, timedelta
from io import StringIO

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from ai.models import AIInteraction
from ai.tests.test_tasks import _make_active_sibling_interaction, _make_interaction

START = datetime(2026, 3, 1, tzinfo=UTC)
WINDOW = ("--start", "2026-03-01", "--end", "2026-04-01")
RATE = ("--rate", "deepseek", "fixture", "USD", "0.123456789123", "2.1")


def report(*args):
    out = StringIO()
    call_command("ai_usage", *args, stdout=out)
    return out.getvalue()


class UsageReportTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.seed = _make_interaction()
        AIInteraction.objects.filter(pk=cls.seed.pk).update(
            created_at=START - timedelta(microseconds=1)
        )

    def add(self, *, created=START, model="fixture", **fields):
        row = _make_active_sibling_interaction(self.seed)
        AIInteraction.objects.filter(pk=row.pk).update(
            created_at=created, model=model, prompt="private-prompt", **fields
        )

    def test_utc_window_grouping_coverage_and_exact_estimate(self):
        self.add(
            status="SUCCEEDED",
            attempt_count=3,
            latency_ms=125,
            tool_calls_count=2,
            completed_at=START + timedelta(seconds=45),
            input_tokens=7,
            output_tokens=2,
            total_tokens=9,
        )
        self.add(
            status="FAILED",
            attempt_count=1,
            latency_ms=0,
            error_code="TIMEOUT",
            completed_at=START + timedelta(seconds=3),
            input_tokens=1000,
        )
        self.add(status="PENDING", error_code="private-error", attempt_count=0)
        self.add(
            model="second", provider="other", created=START + timedelta(days=31, microseconds=-1)
        )
        self.add(created=START + timedelta(days=31))
        with self.assertNumQueries(1) as queries:
            raw = report(*WINDOW, *RATE, "--format", "json")
        self.assertNotIn('"prompt"', queries[0]["sql"])
        self.assertNotIn("private-", raw)
        self.assertNotIn(str(self.seed.trip_id), raw)
        result = json.loads(raw)
        self.assertEqual(result["interactions"], 4)
        first, second = result["groups"]
        self.assertEqual((first["provider"], first["model"]), ("deepseek", "fixture"))
        self.assertEqual(first["statuses"], {"SUCCEEDED": 1, "FAILED": 1, "PENDING": 1})
        self.assertEqual(first["current_errors"], {"TIMEOUT": 1, "OTHER": 1})
        self.assertEqual(first["worker_claims"], 4)
        self.assertEqual(first["retries"], 2)
        self.assertEqual(first["tool_calls"], 2)
        self.assertEqual(first["provider_ms"], {"samples": 2, "p50": 0, "p95": 125})
        self.assertEqual(first["end_to_end_ms"], {"samples": 2, "p50": 3000, "p95": 45000})
        self.assertEqual(first["input_tokens"], {"samples": 2, "sum": 1007})
        self.assertEqual(first["output_tokens"], {"samples": 1, "sum": 2})
        self.assertEqual(first["total_tokens"], {"samples": 1, "sum": 9})
        self.assertEqual(first["paired_usage_samples"], 1)
        self.assertEqual(first["estimated_cost"]["amount"], "0.000005064197523861")
        self.assertEqual(first["estimated_cost"]["currency"], "USD")
        self.assertEqual(second["estimated_cost"], {"amount": None, "reason": "missing_rate"})
        self.assertEqual(second["provider_ms"], {"samples": 0, "p50": None, "p95": None})
        self.assertEqual(second["input_tokens"], {"samples": 0, "sum": None})
        text = report(*WINDOW, *RATE)
        self.assertIn("deepseek / fixture", text)
        self.assertIn("amount=0.000005064197523861", text)
        self.assertIn("amount=unknown", text)
        self.assertIn("cache", text)
        self.assertNotIn("private-", text)

    def test_missing_zero_and_separate_currencies(self):
        self.add(input_tokens=0, total_tokens=0)
        self.add(model="zero", input_tokens=0, output_tokens=0)
        args = (*WINDOW, *RATE, "--rate", "deepseek", "zero", "VND", "0", "1")
        first, second = json.loads(report(*args, "--format", "json"))["groups"]
        self.assertEqual(first["total_tokens"], {"samples": 1, "sum": 0})
        self.assertIsNone(first["estimated_cost"]["amount"])
        self.assertEqual(first["estimated_cost"]["reason"], "no_paired_usage")
        self.assertEqual(second["estimated_cost"]["amount"], "0")
        self.assertEqual(second["estimated_cost"]["currency"], "VND")

    def test_empty_window_and_invalid_options(self):
        self.assertEqual(json.loads(report(*WINDOW, "--format", "json"))["groups"], [])
        for args in [
            ("--start", "2026-02-29", "--end", "2026-03-01"),
            ("--start", "2026-03-01", "--end", "2026-03-01"),
            ("--start", "2026-03-01", "--end", "2026-04-02"),
            (*WINDOW, *RATE, *RATE),
            (*WINDOW, *RATE[:-1], "NaN"),
            (*WINDOW, *RATE[:-1], "-1"),
            (*WINDOW, *RATE[:-3], "usd", "1", "2"),
        ]:
            with self.subTest(args=args), self.assertRaises(CommandError):
                report(*args)
