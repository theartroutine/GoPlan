"""Render the same Markdown locally and in the Actions job summary."""

import argparse
import json
from pathlib import Path


def signals(row, previous):
    if row["errors"]:
        return "errors"
    if not previous or previous["errors"]:
        return "no baseline"
    if row.get("sql_count", 0) > previous.get("sql_count", 0):
        return "SQL increased"
    # Live counters are approximate, so only a whole extra transaction counts.
    if row.get("pg_xacts_per_op", 0) > previous.get("pg_xacts_per_op", 0) + 1:
        return "SQL increased"
    change = row["p50_ms"] - previous["p50_ms"]
    if change > max(1, previous["p50_ms"] * 0.30):
        return "repeat to confirm"
    return ""


def render(current, previous=None):
    print(f"### GoPlan {current['profile']} at `{current['environment']['revision'][:12]}`")
    if previous and any(current[key] != previous[key] for key in ("schema", "profile")):
        print("\nIncompatible baseline. Starting a new series.")
        previous = None
    if previous:
        print(f"\nCompared with `{previous['environment']['revision'][:12]}`.")
        if any(current["environment"][key] != value for key, value in previous["environment"].items()
               if key != "revision"):
            print("Environment changed. Repeat under matching conditions.")
    print("\nScenario | OK | Errors | p50 ms | p95 ms | ops/s | SQL | Prior p50 ms | Signal")
    print("---|---:|---:|---:|---:|---:|---:|---:|---")
    for name, row in current["scenarios"].items():
        old = previous["scenarios"][name] if previous else None
        print(name, row["samples"], row["errors"], row["p50_ms"], row["p95_ms"],
              row["ops_s"], row.get("sql_count", ""), old["p50_ms"] if old else "",
              signals(row, old), sep=" | ")
    video = current["scenarios"].get("bff_video_range", {})
    if "first_body_p50_ms" in video:
        print(f"\nVideo time to first body (p50) was {video['first_body_p50_ms']} ms.")
    for name, row in current["scenarios"].items():
        if "pg_xacts_per_op" in row:
            print(f"\n{name}: the first socket received the message after {row['first_delivery_p50_ms']} ms"
                  f" (p50). Per message, PostgreSQL saw about {row['pg_sessions_per_op']} new sessions"
                  f" and {row['pg_xacts_per_op']} transactions, with an observed peak of"
                  f" {row['pg_peak_connections']} client connections open at once.")
    print("\nTiming flags are advisory. Repeat before investigating. SQL is a separate in-process probe.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("current", type=Path)
    parser.add_argument("previous", type=Path, nargs="?")
    args = parser.parse_args()
    render(json.loads(args.current.read_text()),
           json.loads(args.previous.read_text()) if args.previous else None)
