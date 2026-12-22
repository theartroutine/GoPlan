# Web service checks

Keep probes on the internal Django listener. Use an allowed host and HTTPS
where required. Keep browser traffic on the existing Next.js BFF.

- `GET /health/live/` returns 200 if Django can serve a request. It needs no
  database, Redis or worker. Check listener and startup logs if it fails.
- `GET /health/ready/` returns 200 after PostgreSQL `SELECT 1` and Redis
  cache and channel pings. These share a two-second budget. A 503 means
  stop routing traffic and check the `readiness_failed` log for the first
  failing dependency. Check connectivity and configuration, then retry.
  Both probes accept HEAD and disable caching. Dev Compose checks readiness
  every 15 seconds after allowing for migration and startup.

From the repo root with the dev stack running:

```sh
podman compose exec backend python manage.py service_health
podman compose logs --since 5m backend-scheduler backend-worker backend-memory-render-worker
```

The command returns a JSON snapshot with a four-second collection deadline.
Read the fields even if the command exits successfully.

- `broker: unavailable` means Redis queue depths could not be read.
  A null measurement is unknown. Check connectivity and retry.
- For `celery` and `memory_render`, zero pending with a responding consumer
  means no backlog. A worker could still be running a task. Pending counts
  exclude reserved and running tasks. Zero responding consumers means
  respondents reported no subscription to that queue. Null means no usable
  replies within the inspection window. Check worker logs, queue selection
  and broker connectivity if backlog grows or replies stay missing.
- Compare `media` snapshots. Rising oldest queued age (seconds since last
  update) calls for checking the render worker. Overdue renders use the
  scheduler's photo-dependent recovery deadline, and include queued renders
  untouched for an hour, which recovery republishes in case the broker lost
  them. A healthy backlog longer than an hour also uses up recovery attempts,
  so a render that waits about three hours fails. Failed counts include
  historical failures. Check worker logs for new failures and scheduler logs
  for repeated errors or missing cycles. The dev scheduler runs reminder, AI
  and render recovery commands then sleeps 60 seconds. Once an hour it also
  prunes expired WebSocket tickets and refresh token records. AI recovery
  fails a prompt that no worker claimed within ten minutes. The worker and AI
  recovery both stop at `GOPLAN_AI_MAX_ATTEMPTS` total runs (4 by default), so
  give them the same value. The scheduler's status cannot be inferred from HTTP
  probes or worker replies.

Filter backend JSON logs on `message=http_request`. Group by route and method,
track 4xx and 5xx separately, and compare `duration_ms` percentiles over time.
This measures Django response creation and excludes streamed body transfer.
Keep service logs private.

## GoPlanAI usage

Run from the backend shell with operator database access. Keep reports private.
The command reads aggregate inputs only and never contacts a provider.

```sh
python manage.py ai_usage --start 2026-03-01 --end 2026-04-01
python manage.py ai_usage --start 2026-03-01 --end 2026-04-01 --format json \
  --rate "$provider" "$model" "$currency" "$input_per_million" "$output_per_million"
```

- Choose 1 to 31 UTC days by interaction creation time, including the start
  and excluding the end. Groups use the recorded provider and model. Status
  and errors reflect the current row, so pending work can change a later report.
- Worker claims include recovery runs and failures before AI was called.
  Retries count claims after the first per interaction. Provider latency covers
  one attempt including an optional chat read and second completion. The worker
  owns retries. Earlier records may include SDK retries, local repairs or omit
  failed calls. End-to-end spans creation to completion including queue time
  and retry delays. Both use nearest-rank percentiles in milliseconds.
- Each interaction keeps at most one provider snapshot. A later measured attempt
  replaces earlier counts. Within an attempt, token counts sum both responses
  when available. Missing fields stay unknown. If a second request times out,
  only the first response is measured. Tool counts include successful reads
  and local repairs. Each token field has its own sample count.
  Unknown values appear as `null` in JSON. A measured zero counts as a sample.
- Supply the exact provider and model labels, uppercase currency code and
  non-negative decimal rates per million tokens (up to 12 digits on each side
  of the decimal point). Repeat `--rate` for each priced group. Cost is a decimal
  string using only rows with both input and output counts. Missing rates or
  no paired rows yield unknown cost. The total token counter is never charged
  again. The estimate assumes one flat input price across cache hits and misses.
  Earlier attempts, cache pricing and historical rate changes cannot be
  reconstructed. Use the provider's invoice for reconciliation.
