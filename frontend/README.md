# GoPlan web development

The responsive client uses the Next.js App Router, React, TypeScript, Tailwind CSS and shadcn/ui. Start with [local services and environment files](../README.md#local-development). Run the commands on this page from `frontend/` with Node 22 and pnpm 11.9.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://localhost:3000`. In the local templates, `NEXT_PUBLIC_APP_BASE_URL` is the web origin, `NEXT_PUBLIC_API_BASE_URL` is the Django origin used by the BFF, and `NEXT_PUBLIC_WS_URL` is the WebSocket base without a path. Keep credentials out of all `NEXT_PUBLIC_*` settings.

## Trace an HTTP request

1. Find the screen under [app](app/) and its feature in [features](features/). For example, the expense report uses [trip tab data](features/trips/presentation/trip-tab-data.tsx), the [expense client](features/trips/infrastructure/expenses-api.ts) and the [report formatter](features/trips/domain/expense-report.ts).
2. Use the shared [Axios client](shared/http/bff-client.ts) for browser API calls. It sends the in-memory access token to the same-origin `/api` route. The browser also sends the HttpOnly refresh cookie. Never store either token in local or session storage.
3. Follow the named method in [app/api](app/api/). The [protected upstream helper](app/api/_lib/protected-upstream.ts) can refresh when the access token is absent or the upstream returns 401. Concurrent refreshes for one cookie share [one in-flight call](app/api/auth/_lib/refresh.ts) in a server process. After a successful refresh, the BFF updates the cookie. A successful retry returns the new access token via `X-Access-Token` on a non-cacheable response.
4. Trace the upstream path through [Django routing](../backend/configs/urls.py), the [API includes](../backend/api/urls.py), then the app's URL patterns, view, serializer and service. The service rechecks the current actor and trip state. Keep the web types, validation errors and callers aligned.

### Choose the route contract

- Use [trip JSON forwarding](app/api/trips/_lib/trip-json.ts) for fixed 200, 201 or 204 successes without query parameters. Each route declares the method, segments, success status and whether to read raw request text. Pass decoded IDs and let the helper encode each segment once. A timeline deletion returns 200 with `{}`. Expense deletion returns an empty 204.
- Preserve dedicated handling for login, pagination, invitation links, optional completion bodies, dynamic statuses, multipart uploads and private reads. The [video proxy](app/api/_lib/video-stream-proxy.ts) handles streaming and range responses. Keep each route's query and header allowlists, error codes, `Retry-After` and cache policy. A route that builds its own error reply uses [the shared error helper](app/api/_lib/upstream-error.ts), so the upstream status and `Retry-After` survive. A non-JSON upstream body is never forwarded: the reply keeps the status with a neutral message, and a non-JSON 2xx becomes a 502. Multipart upload routes need a valid `Content-Length` and answer 400 without it. They reject an oversized body before reading it, with the route's own error: 413 for photos and covers, 400 `AVATAR_TOO_LARGE` for the avatar to match Django.
- Public avatar and cover requests use the same web origin. [Next.js rewrites](next.config.ts) `/media/:path*` to Django's `/api/media/files/:path*`. Private trip media has its own access checks.
- [Location search](app/api/location-search/) optionally calls HERE from the server. Plain-text destinations work with search disabled.
- The optional `GOPLAN_INTERNAL_PROXY_SECRET` must match Django when forwarding a trusted client IP for throttling. It belongs only on the two servers.

### Session check at page load

[AuthProvider](features/auth/application/auth-context.tsx) checks `GET /api/auth/me` on page load. After a 429, a 5xx or a network failure the status becomes `waiting`, protected pages stay unmounted and the [retry plan](features/auth/application/session-retry.ts) sets the next check. If the request failed without a response while the browser was offline, reconnecting can bring the next automatic check forward. This consumes the same retry and never shortens a server deadline. Automatic waits are limited, then the person decides. A confirmed refusal or three requests that never settle still end in the signed-out state. Handle `waiting` wherever a screen reads the auth status.

## Realtime and trip reads

The [WebSocket manager](features/realtime/infrastructure/ws-manager.ts) requests a short-lived ticket using `POST /api/realtime/ws-ticket` through the BFF. The separate `POST /api/realtime/ws-ticket/refresh` can issue a new ticket for recovery. Both are throttled. Refreshing a ticket also requires a completed profile.

The browser opens `/ws/realtime` directly on the ASGI origin and offers `goplan.realtime.v1` followed by the ticket as WebSocket subprotocols. Django [checks the origin](../backend/configs/asgi.py), [extracts the ticket](../backend/realtime/middleware.py) and [consumes it once](../backend/realtime/services.py) under a database lock. The ticket expires after 60 seconds. Keep credentials out of URLs and logs, including handshake headers.

The socket opens as soon as the account is authenticated. The trip layout [subscribes](features/trips/application/trip-tab-sync.ts) even when Chat is closed. [One subscription](features/trips/presentation/trip-context.tsx) per viewer and trip starts beside the detail read and survives a foreground refresh. A read that started before the first `trip.subscribed` runs again after it. A read that started later does not. Without a socket, entry still waits up to 1.2 seconds before HTTP. Each `trip.invalidated` event carries a trip ID and a domain. A trip change refreshes detail and dependent permissions. Poll and checklist changes refresh only open panels. Expenses also invalidate the report. Mounted consumers can use [useTripInvalidation](features/trips/presentation/trip-invalidation.tsx) to schedule an authorized read for a domain or for `all` on recovery. The client reconciles reads after joining, reconnecting and returning to the foreground. The [tab cache](features/trips/application/trip-tab-read.ts) may supply a preview for up to 60 seconds. Revalidate membership and permissions before enabling mutations. A role-change event prompts a fresh read and cannot confer captaincy.

My Trips has no trip subscription. It [reacts](features/trips/application/use-trip-access-events.ts) to live removal and cancellation notices on the same socket. A removal hides the trip at once, then the loaded pages are read again. Connecting and returning to the foreground also read them. Old notices in the notification list never hide a trip, because the person may have rejoined.

## Contracts worth checking

All trip suffixes below follow `/api/trips/{tripId}`. See the [accounting rules](../README.md#roles-and-expenses) for worked examples.

| Operation | Contract |
|---|---|
| Retry a create or state change | `POST /api/trips`, `POST /start`, `POST /invitations`, `POST /timeline/sections/{sectionId}/activities` and `POST /settlement/finalize` take an optional `request_id`. The [retry key](features/trips/application/retry-key.ts) stays the same while the payload is unchanged and the last attempt got no answer, a timeout or a 5xx, including the BFF's 504. The same actor and key return the first result: the trip, the invitation batch in its current state, the activity, a started trip or the still-active settlement. A changed payload returns 409 `REQUEST_ALREADY_PROCESSED`, and a key from a reopened settlement returns 409 `SETTLEMENT_NOT_FINALIZED`. Older callers may omit the key. |
| Transfer captaincy | `POST /transfer-captaincy` takes `captain_membership_id`, `target_membership_id` and `trip_updated_at`. Refresh member data after a conflict. |
| Create or edit an expense | `POST /expenses` or `PATCH /expenses/{expenseId}` uses user IDs for participants. Custom `split_values` pair each `user_id` with a decimal string `value`. Replacing `split_mode` requires `expected_updated_at` on edit. Each open create form sends one retry-safe `request_id`, so a retry after a lost response returns the saved expense. AI expense creation drafts an equal split. Use Expenses to change custom allocations. |
| Record a payment or delete an expense | `PATCH /expenses/{expenseId}/contributions/{userId}` takes `amount` and the `expected_updated_at` the editor read. `DELETE /expenses/{expenseId}` takes it as a query parameter. A changed expense returns 409 `PARTICIPANT_CONFLICT`; reload before saving again. Older callers may omit the version. |
| Propose a cost | `POST /expense-proposals` carries a retry-safe `request_id`. A captain reviews it at `POST /expense-proposals/{proposalId}/decision`. Editing an AI draft is a separate flow. |
| Read spending | Overview and Expenses share `GET /expenses`. The [budget comparison](features/trips/domain/expenses-money.ts) uses the dashboard currency and totals. A failed read must not display stale spending. `summary`, balances, `expense_count` and the filter `expense_counts` cover the whole trip. `expenses` is one page of 50, newest first. The BFF forwards only `cursor`, `limit` (at most 100), `filter` (`all`, `attention`, `missing` or `overfunded`) and `q`, and returns `next_cursor`. The [client](features/trips/infrastructure/expenses-api.ts) keeps the last copy in memory and revalidates it with `If-None-Match`. A 304 reuses that copy. Responses are `private, no-store`. |
| Upload trip photos | `POST /photos` takes repeated multipart `files`. The [review](features/trips/presentation/photo-upload.tsx) sends a random `review_id` and the signed-in `actor_id` together. Django rejects a changed actor and returns the same stored photos for matching bytes in that review, even after a lost response. A new review starts a new upload. Legacy clients may omit both IDs. `GET /photos` and `GET /memories` return `results` with bare `next` and `previous` cursors, never Django URLs. |
| Download a report | `GET /expenses/report` returns private JSON. The [report page](features/trips/presentation/expense-report-page.tsx) reloads it before building the CSV. A failed or superseded read stops the download. |
| Complete a trip | [The review dialog](features/trips/presentation/trip-completion-action.tsx) loads `GET /close-out` and sends `expected_revision` with `POST /complete`. Reload on `CLOSE_OUT_CHANGED` and resolve `SETTLEMENT_REQUIRED` in Expenses. The API still accepts a legacy empty completion request with role, status and settlement checks. |

## Local checks

The [Web job](../.github/workflows/web-backend.yml) runs the following after dependency installation. For a shell without a local environment file, set the API origin to a loopback fixture for these checks.

```sh
export NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000
pnpm lint
pnpm exec tsc --noEmit
pnpm test --maxWorkers=2 --minWorkers=1
pnpm build
```

Keep Vitest cases next to the code they cover. The [trip JSON tests](app/api/trips/_lib/trip-json.test.ts) exercise named handlers at the fetch boundary. For a real request through Next.js and Django, follow the [Playwright setup](e2e/README.md) and run `pnpm test:e2e`. The runner supplies its own origins and credentials. Check keyboard use, touch, loading, denial and retry behavior on both viewport sizes.

## Local receipt recognition

**Scan a receipt** in Add expense or Propose expense accepts a JPEG or PNG (10 MiB, 20 megapixels and 8192 pixels per side at most). The camera option uses the browser's file picker. The [scanner](features/trips/presentation/receipt-scanner.tsx) previews a canvas and sends only resized pixels to a dedicated [worker](public/receipt-worker.js) after a click. A scan has 30 seconds. Closing the form or cancelling terminates the job. Only the worker permits WebAssembly compilation. No provider key, separate installation or retained original is needed.

The [build](app/receipt-ocr/%5B...asset%5D/route.ts) serves pinned Tesseract WebAssembly and English and Vietnamese models from the web origin. The browser can reuse these static assets for one day. When upgrading `tesseract-wasm`, update the version in the worker import so the library and its WebAssembly binaries change together.

The [parser](features/trips/domain/receipt.ts) looks for a merchant and a labeled total in the trip currency. Review the suggestions, correct them and check the split before submitting. A missing, ambiguous or different currency needs manual entry. There is no expense date field or exchange rate. Only submitted form values become trip data. The ordinary visibility rules apply to titles and notes. Never include private receipt details in a shared title.

Reviewed creates send ordered `participant_membership_ids` alongside user IDs. Keep the same `request_id` when retrying a draft. The server checks the membership snapshot under the trip lock and uses the existing proposal or creation event for replay. The optional direct-create key does not deduplicate a separate new form. Older proposals without membership IDs retain the user and order checks.

The [metrics endpoint](../backend/expenses/receipts.py) accepts only `outcome`, `latency_ms` and `retry` via authenticated `POST /api/trips/{tripId}/receipt-scans`. Count one `goplan.receipts` event per reported attempt. Group by outcome (read, uncertain, failed, cancelled or timeout), count retries and measure latency separately from chat. Local work has zero provider calls and cost. These client-reported events are best effort, can be dropped on disconnect or throttling and are unsuitable for billing.

## Offline itineraries

On a personal device, open Schedule in an active trip and choose **Save offline**.
Use a separate passphrase of at least 12 characters. Each save reads the current
session, trip and timeline through the BFF. Updating is explicit and replaces the
previous copy only after encryption succeeds. Reopen GoPlan at the root, trip,
Overview, Schedule or Documents while disconnected. A direct Checklist visit
also opens the reader and explains that tasks require a connection. Unlock to read saved trips, then lock
or remove a copy. A device without a network cannot learn that access changed.
After reconnecting the online app checks membership again. Saved copies expire
after seven days by the device clock and the browser can evict them sooner.

The [root worker](public/sw.js) only caches public reader assets. Bump its
shell version when changing them. Preserve the exact allowlist in [proxy.ts](proxy.ts)
and use [the shared registration](shared/offline/register.ts). A rejected
navigation fetch can load the reader. HTTP errors, redirects, API calls,
RSC requests and unrelated routes have no fallback. The OCR worker is separate.

[IndexedDB](public/offline-store.js) holds opaque account and membership digests,
trip IDs, timestamps, salt, IVs and AES-GCM ciphertext. A random revision rejects
late commits after removal or invalidation. The offline passphrase derives a key
in memory with PBKDF2-SHA256. There is no recovery or protection against malicious
same-origin code or a compromised device. Names, locations and meeting points can
contain sensitive free text. Dedicated notes, contact fields, booking references,
documents, credentials and assignments are excluded.

## Offline documents

In Trip documents, saving a file requires a separate decision for each original.
The [document store](public/offline-document-store.js) uses a dedicated IndexedDB
database and one salt per copy. It shares the reader shell, account lifecycle,
seven-day limit and key derivation with itineraries. A document save requires
the worker to acknowledge support for the document reader. An older shell cannot
confirm readiness. See the [privacy and recovery rules](../backend/documents/README.md#optional-offline-copies-on-the-web).
