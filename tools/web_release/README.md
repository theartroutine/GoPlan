# Web release preflight

Run from the repository root with Python 3.12 and Git 2.47 or newer. Use a trusted clone with both histories available locally. Confirm the two printed commit IDs match the intended release inputs. The production tip is a comparison point, never proof of which revision is running.

```sh
python3 tools/web_release/preflight.py                     # origin/main, origin/production
python3 tools/web_release/preflight.py "$APP_SHA" "$DEPLOY_SHA"
python3 -m unittest discover -s tools/web_release
```

The script runs offline. It merges the app into the deploy tree in a disposable Git object directory. It never checks out files, changes refs, loads private env files, starts services or deploys. Exit **2** means inspection failed, **1** means stop for conflicts, drift or missing inputs, **0** means the static checks passed. Always complete the manual gates below before requesting release approval.

The overlay list covers changes since the common ancestor. Review the contents of allowed paths too. The script checks names and text markers in the repository's current Compose, Containerfile and source layout. It cannot validate YAML semantics, effective settings, image contents or startup readiness. Template names include commented examples. Review added and removed names, optional defaults and any changed values privately.

## Before scheduling downtime

- Resolve conflicts and deployment-only defects on the development machine in a separately approved release. Keep app changes on main. **Stop if the image still copies package-lock.json or runs npm ci.** Verify Node 22, the package.json pnpm pin, both pnpm YAML files before frozen install, pnpm in the builder, and standalone server.js with public and .next/static. Build and boot the exact images in isolation. Check both build contexts exclude private files and uploads.
- Validate Compose privately without printing expanded secrets. Supply NEXT_PUBLIC_API_BASE_URL for the internal BFF upstream, NEXT_PUBLIC_APP_BASE_URL for the HTTPS site and NEXT_PUBLIC_WS_URL for the WSS base at build time. Rebuild for changes. Verify NEXT_ENABLE_HSTS and NEXT_ALLOWED_DEV_ORIGINS. Keep GOPLAN_INTERNAL_PROXY_SECRET identical on the two servers and out of build arguments. Keep optional providers disabled during rehearsal.
- Verify DJANGO_DEBUG is off, internal backend host allowed, public origins explicit in CORS_ALLOWED_ORIGINS and CSRF_TRUSTED_ORIGINS, and PUBLIC_APP_BASE_URL and FRONTEND_BASE_URL consistent. The edge terminates TLS. The internal HTTP hop requires the documented DJANGO_SECURE_SSL_REDIRECT override. Keep browser HTTP on the BFF and expose only /ws/realtime on the API ingress.
- Match DB_NAME, DB_USER and DB_PASSWORD to POSTGRES_DB, POSTGRES_USER and POSTGRES_PASSWORD. Check database host and port. Separate Redis channels, broker, results and cache. Verify the shared media mount and FFmpeg. Retain previous image digests, revision and matching private configuration. Rehearse restore into a fresh PostgreSQL 16 database with matching media and isolated Redis. Measure migration duration, lock time and disk headroom on representative synthetic history.

## Upgrade rehearsal and release gates

1. Start from the prior schema. Seed multiple trips, an empty trip, tied timestamps, user and AI messages, deleted rows and more than 1,000 messages in one trip. Record IDs, counts and hashes of prior columns. Prove snapshot restore and legacy writes in a separate database.
2. Before a real migration, obtain approval, block ingress and writes, pause the scheduler, drain or inventory queued and running work, then stop all writers including workers and old ASGI processes. Capture and verify a consistent database and media backup and record the queue boundary. Keep the old images. The deploy stack shares volume names with development.
3. Review `python manage.py migrate --plan` from the candidate backend. Use one migration runner. Compose starts workers and the scheduler independently of the backend's automatic migration. Hold them and the frontend until `python manage.py migrate --check` passes. A started container alone cannot establish readiness.
4. For trips 0010 then chat 0007, check prior hashes and counts before resuming writes. Per trip, ordering by (updated_at, id) must give change_sequence 1 through N, including deleted and AI rows. Trip.chat_change_sequence must equal N, including zero for empty trips. The batch size bounds Python work per update. Plan for a transaction spanning the backfill and index build.
5. Smoke Daphne and Next.js privately. Check /login returns 200 and anonymous /api/auth/me returns 401. Sign in with a test account through the BFF, reload, open a trip and check authenticated reads, authorized media and denied access. Verify a one-use ticket via /api/realtime/ws-ticket, allowed-origin WebSocket ping/pong and chat delivery. A 101 alone also occurs before authentication rejection. Check desktop and 375 px. Treat test writes as writes for rollback.
6. Start matching workers. Verify Celery active queues and successful test delivery on celery and memory_render (render concurrency one). Start a single scheduler last. Check dispatch_timeline_reminders, recover_ai_interactions and recover_memory_renders results across cycles. Investigate failed counters, stuck jobs, retries and duplicate sends. Recovery depends on expired AI locks and per-render deadlines. Hold traffic on failure.

## Rollback decision

- **No schema or data change** and old settings, queues and images still compatible. Restore the previous image set and configuration together, repeat smoke checks, then reopen.
- **Migration started, failed or state uncertain.** Freeze all writers. Inspect applied migrations and database state. Never run the previous app against the upgraded trip/chat schema. Its inserts omit new non-null columns and edits bypass sequencing. Never assume reversing the chat migration preserves cursors.
- **No writes since the verified backup.** With restore approval, restore into a fresh database, pair with the corresponding media and old images, isolate stale caches and queues, reconcile outstanding tasks, verify hashes, migration state and old reads/writes, then switch over. Preserve the failed state for investigation.
- **Writes occurred or the backup is unverified.** Keep maintenance mode, preserve both states and reconcile new records, files and queued side effects. Prefer a tested forward fix. Require explicit owner approval of any data loss and a verified restore point before switching back. Never purge queues, prune rollback images or drop the live database as a shortcut.
