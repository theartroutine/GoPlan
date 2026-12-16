"""Read-only GoPlanAI interaction snapshots for operators."""

import json
import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from decimal import Decimal, localcontext
from itertools import groupby
from operator import itemgetter

from django.core.management.base import BaseCommand, CommandError

from ai.models import AIInteraction, AIInteractionErrorCode, AIInteractionStatus

NOTES = (
    "Worker claims include pre-provider failures. Retries are claims after the first.",
    "One snapshot per interaction combines calls within the measured attempt. Earlier attempts are unknown.",
    "End-to-end includes queueing and retries. Older provider timings may include local repairs.",
    "Estimates cover paired observed usage only, at flat input rates without cache adjustments.",
    "Missing usage and retry history prevent billing reconciliation.",
)
TOKEN_FIELDS = ("input_tokens", "output_tokens", "total_tokens")


def _midnight(value):
    try:
        return datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=UTC)
    except ValueError:
        raise CommandError("Dates must be YYYY-MM-DD.") from None


def _rates(entries):
    rates = {}
    for provider, model, currency, input_rate, output_rate in entries:
        key = provider, model
        if key in rates:
            raise CommandError("Supply only one rate per provider and model.")
        if not re.fullmatch("[A-Z]{3}", currency) or not all(
            re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,12})?", rate)
            for rate in (input_rate, output_rate)
        ):
            raise CommandError("Use a three-letter currency and non-negative decimal rates.")
        rates[key] = currency, Decimal(input_rate), Decimal(output_rate)
    return rates


def _latency(samples):
    samples.sort()
    n = len(samples)
    return {
        "samples": n,
        "p50": samples[(n - 1) // 2] if n else None,
        "p95": samples[(95 * n - 1) // 100] if n else None,
    }


def _estimate(rate, paired, inputs, outputs):
    if rate is None:
        return {"amount": None, "reason": "missing_rate"}
    currency, input_rate, output_rate = rate
    # Preserve all configured decimals even for large aggregated counters.
    with localcontext() as ctx:
        ctx.prec = 60
        cost = (inputs * input_rate + outputs * output_rate) / 1_000_000
    return {
        "currency": currency,
        "input_per_million": str(input_rate),
        "output_per_million": str(output_rate),
        "amount": format(cost, "f") if paired else None,
        "reason": "flat_rate_observed_only" if paired else "no_paired_usage",
    }


def _summarize(rows, rate):
    statuses, errors = Counter(), Counter()
    sums, samples = Counter(), Counter()
    provider_ms, end_to_end_ms = [], []
    claims = retries = tools = paired = inputs = outputs = 0
    for row in rows:
        status, error = row["status"], row["error_code"]
        statuses[status if status in AIInteractionStatus.values else "OTHER"] += 1
        if error:
            errors[error if error in AIInteractionErrorCode.values else "OTHER"] += 1
        claims += row["attempt_count"]
        retries += max(0, row["attempt_count"] - 1)
        tools += row["tool_calls_count"]
        if row["latency_ms"] is not None:
            provider_ms.append(row["latency_ms"])
        if row["completed_at"] and row["completed_at"] >= row["created_at"]:
            elapsed = row["completed_at"] - row["created_at"]
            end_to_end_ms.append(elapsed // timedelta(milliseconds=1))
        for field in TOKEN_FIELDS:
            if row[field] is not None:
                samples[field] += 1
                sums[field] += row[field]
        if row["input_tokens"] is not None and row["output_tokens"] is not None:
            paired += 1
            inputs += row["input_tokens"]
            outputs += row["output_tokens"]

    return {
        "interactions": statuses.total(),
        "statuses": dict(statuses),
        "current_errors": dict(errors),
        "worker_claims": claims,
        "retries": retries,
        "tool_calls": tools,
        "provider_ms": _latency(provider_ms),
        "end_to_end_ms": _latency(end_to_end_ms),
        **{field: {"sum": sums.get(field), "samples": samples[field]} for field in TOKEN_FIELDS},
        "paired_usage_samples": paired,
        "estimated_cost": _estimate(rate, paired, inputs, outputs),
    }


def _text(report):
    yield f"GoPlanAI created UTC [{report['start']}, {report['end']})"
    yield f"Interactions: {report['interactions']}"
    for group in report["groups"]:
        yield f"\n{group['provider']} / {group['model']}"
        for field, value in group.items():
            if field in ("provider", "model"):
                continue
            if isinstance(value, dict):
                value = (
                    ", ".join(f"{k}={v if v is not None else 'unknown'}" for k, v in value.items())
                    or "none"
                )
            yield f"  {field}: {value}"
    yield from report["notes"]


class Command(BaseCommand):
    help = "Report GoPlanAI interactions created in a UTC window of up to 31 days."

    def add_arguments(self, parser):
        parser.add_argument("--start", required=True, help="Inclusive YYYY-MM-DD")
        parser.add_argument("--end", required=True, help="Exclusive YYYY-MM-DD")
        parser.add_argument("--format", choices=("text", "json"), default="text")
        parser.add_argument(
            "--rate",
            nargs=5,
            action="append",
            default=[],
            metavar=("PROVIDER", "MODEL", "CURRENCY", "INPUT", "OUTPUT"),
            help="Flat rates per million tokens. Repeat for different provider/model pairs.",
        )

    def handle(self, *args, **options):
        start, end = _midnight(options["start"]), _midnight(options["end"])
        if not timedelta(0) < end - start <= timedelta(days=31):
            raise CommandError("Select between 1 and 31 UTC days.")
        rates = _rates(options["rate"])
        rows = (
            AIInteraction.objects.filter(created_at__gte=start, created_at__lt=end)
            .order_by("provider", "model")
            .values(
                "provider",
                "model",
                "status",
                "error_code",
                "attempt_count",
                "tool_calls_count",
                "latency_ms",
                "created_at",
                "completed_at",
                *TOKEN_FIELDS,
            )
            .iterator()
        )
        groups = [
            {"provider": key[0], "model": key[1], **_summarize(items, rates.get(key))}
            for key, items in groupby(rows, key=itemgetter("provider", "model"))
        ]
        report = {
            "start": start.date().isoformat(),
            "end": end.date().isoformat(),
            "timezone": "UTC",
            "end_exclusive": True,
            "interactions": sum(group["interactions"] for group in groups),
            "groups": groups,
            "notes": NOTES,
        }
        if options["format"] == "json":
            return json.dumps(report, sort_keys=True)
        return "\n".join(_text(report))
