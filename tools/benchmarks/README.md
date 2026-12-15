# Web performance

Use a trusted checkout on Linux with cgroup v2, a systemd user session with memory control,
local Docker at /var/run/docker.sock, Python 3.12, Node 22 and pnpm 11.9.0.
Prepare dependencies once from the repository root.

```sh
python3.12 -m venv backend/.venv
. backend/.venv/bin/activate
python -m pip install -r backend/requirements.txt -r tools/benchmarks/requirements.txt
pnpm --dir frontend install --frozen-lockfile
docker pull postgres:16-alpine
docker pull redis:7-alpine
python -m unittest discover -s tools/benchmarks
mkdir -p output
```

Run smoke after a change. Use periodic for a baseline and repeat it on the same idle
machine at the revision under investigation. Include the lock on shared development hosts.

```sh
flock /tmp/goplan-web-stability-heavy.lock python tools/benchmarks/run.py > output/smoke.json
flock /tmp/goplan-web-stability-heavy.lock python tools/benchmarks/run.py periodic > output/base.json
flock /tmp/goplan-web-stability-heavy.lock python tools/benchmarks/run.py periodic > output/current.json
python tools/benchmarks/report.py output/current.json output/base.json
```

Only the profile is configurable. The runner builds a clean production Next.js copy and
starts one Daphne with disposable E2E settings (Django debug on). It ignores inherited
service configuration, dotenv files, proxies and credentials. It creates two fresh
loopback-only containers, private cache, channels, broker and result databases, temporary
media and random credentials. No tasks, AI, mail, renderer or external targets are needed.
The runner uses only local images and cleans up its own IDs, servers and directory on exit.
Allow space for a frontend copy including node_modules. The application group uses at most
two CPUs and 4 GiB, PostgreSQL one CPU and 512 MiB, Redis one CPU and 128 MiB. The run
deadline is 390 seconds including the 240 second build allowance. Timed network operations
have six seconds each. Exit 1 means measured errors. Exit 2 means setup, warmup or a
correctness check failed. Do not use a failed run as a baseline.

## Measurements

Build, migrations, fixtures, readiness, login and initial subscriptions are outside the
timers. Use 2 warmups and 4 measured operations for smoke, 2 and 20 for periodic, except
for reconnect (1 and 2 or 6). These counts stay within the normal application throttles,
with no benchmark-only rates. Four synthetic travelers have completed profiles. The captain
reads the trip list directly and for the SQL probe (25 reads). A fourth traveler who belongs
to the same 25 trips reads it through Next.js (22 reads). Both stay under the per-user
`trips_list` rate of 30 per minute and the general rate of 60 per minute. Twenty more members
share one trip for the fan-out scenario. Their access tokens are minted in process, so
they need no login, and each requests one socket ticket through Next.js.

| Scenario | Unit of work |
| --- | --- |
| django_trips, bff_trips | Two concurrent GETs per batch using pooled HTTP connections. Time each authenticated first page through response validation. A search matches 24 of 25 trips, returns 20 and has a next cursor. The direct ASGI probe is a service client. The BFF probe includes both HTTP hops. |
| SQL | Separate synchronous Django test client using the captain's access token. Count statements on the default connection for the same request, discard one warmup and require two matching positive counts. No SQL text or timing attribution. |
| bff_video_range | Two concurrent authenticated reads. Check 206, Content-Range and every returned byte across the 1 MiB stream chunk boundary on a 2 MiB synthetic file. A separate invalid range must return 416. Measure first body and full delivery separately. Exclude decoding and rendering. |
| ws_reconnect | Close one subscriber, obtain a new single-use ticket through Next.js, open the origin-checked ASGI socket with the ticket subprotocol and wait for the trip subscription acknowledgement. Excludes client backoff. |
| bff_chat_to_two | One BFF chat POST through 201 and matching persisted message IDs on both subscribed travelers' sockets, including the reconnected one. Includes Redis delivery and authorization. Excludes browser rendering. |
| bff_chat_to_20 | Twenty members each hold one chat socket on the same trip. One member posts through Next.js and the operation ends when every socket, including the sender's, has the message with the posted client ID. Also reports when the first socket received it. During the measured operations a probe samples `pg_stat_activity` every 20 ms for the peak number of open client connections, and reads `pg_stat_database` before and after for new sessions and transactions per message. The probe subtracts its own statements. The counters are approximate and assume connections close after use, as with the default `CONN_MAX_AGE=0`. |
| settlement_8/14/16/18 | Sequential in-process Decimal calculations. Non-pair inputs force partition search through 16 balances and the fallback at 18. Also run alternating units at 16 and reversed pairs at 18. Check positive amounts, transfer counts and conservation outside the timer. |

Successful latencies use nearest-rank percentiles. Small-sample p95 may be the maximum.
Throughput is successful operations per elapsed second including failed attempts for
network tests, and per second of computation for settlement. Do not subtract medians
to estimate proxy overhead or extrapolate these closed batches to production capacity.

## Periodic reports

Run **Web performance** manually or see the Tuesday 04:37 UTC run. A single hosted Ubuntu
job compares with the last successful run on main, scheduled or manual. A manual run on
another branch measures that branch against main but never becomes the reference. The
first run or an expired artifact starts a fresh reference. The summary and the 21-day
`performance` artifact contain aggregate results only. No PR timing gate is installed.

A median increase must exceed both 30% and 1 ms to flag a timing change. More than one
extra PostgreSQL transaction per fan-out message is flagged as an SQL increase. Repeat under
matching conditions at least twice, checking runner load, versions, tails and throughput
before attributing the difference to a revision. Inspect extra SQL or failures first.
Compare only matching profiles and schema versions. Increment the schema when changing
workloads or measurement definitions.

## Worked example

One periodic run on e5e2e43 (x86_64 Linux, two CPUs, Python 3.12.13, Node 22.22.3)
completed all 206 samples without errors. The trip page took three SQL statements.
The p50/p95 times in ms were 24.1/25.7 for Django, 30.0/64.1 through Next.js,
33.0/50.0 for the video range, 39.4/40.5 for reconnect and 107.7/116.6 for chat.
The 16-balance search took 39.2 ms at p50. These are local observations, not thresholds.

To check detection without changing the application, run this against your own periodic
baseline. It edits a copy in memory and should flag both rows.

```sh
python - <<'PY'
import json
from pathlib import Path

sample = json.loads(Path("output/base.json").read_text())
sample["scenarios"]["django_trips"]["sql_count"] += 1
sample["scenarios"]["bff_trips"]["p50_ms"] *= 1.5
Path("output/control.json").write_text(json.dumps(sample))
PY
python tools/benchmarks/report.py output/control.json output/base.json
```
