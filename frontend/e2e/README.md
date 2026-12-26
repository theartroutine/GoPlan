# Browser journeys

Run on Linux with local Docker at `/var/run/docker.sock`, Python 3.12, FFmpeg, Node 22
(see the repository's `.nvmrc`) and pnpm 11.9.0. From the repository root run

```sh
cd backend
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
cd ../frontend
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
```

The last command owns the stack. Run it again for a fresh database and new
ports. No existing app, Compose project, dotenv file or provider key is needed.
The runner builds a temporary copy of the web app with its installed dependencies,
runs migrations on a new PostgreSQL 16 container and starts a dedicated Redis 7
container for cache, realtime and Celery. All ports bind to loopback. Cleanup
targets the two newly returned container IDs, child processes and private
temporary directory, including media and Playwright failure context. Server logs,
traces, screenshots and videos are excluded from CI output. When a test fails, the
runner first prints its error context, a text snapshot of the page's accessibility
tree, with the same credential redaction as the test output.

## HTTP contracts

The same `pnpm test:e2e` command runs `*.contract.ts` once in the Playwright
`contracts` project. The Node worker gives the web Axios client the disposable
Next.js origin. Requests use the real BFF routes and Django responses. Logins
and invitation credentials exist only for that run. Browser journeys cover
cookie handling and the user interface separately.

[Web contracts](web.contract.ts) use [deterministic trips](../../backend/e2e/web_contracts.py)
for pagination, splits, proposals, settlement, invitations and chat. The
independent chat trip and the retry key replays have separate captains so the
tests fit the normal per-user rate limit. Timeline deletion must return 200 with an empty object.
Expense deletion must return 204 with no body. Assertions also cover rounding,
stale edits, report totals, departed payers and the revision checked at completion.

The [captaincy](captaincy.contract.ts), [checklist](checklist.contract.ts) and
[poll](polls.contract.ts) contracts use their own groups. When changing an
endpoint, check both the client and the expected outcome before updating a
contract. Never save an authenticated response as a fixture.

## What passes through the browser

Playwright runs all journeys in Chromium at 1280 × 800 and in a 375 × 812
touch context. HTTP goes through the Next.js BFF. Realtime uses the app's
WebSocket ticket flow to Django ASGI.

- A reader pages through 120 mixed-height chat messages, checks the reading position
  after loading earlier messages and returns to the latest message.
- A keyboard user skips navigation, checks the desktop tooltip or mobile drawer,
  dismisses notifications, searches and recovers from missing trip dates.
- Two verified friends sign in separately. The captain creates a trip, invites
  the other person, saves a 30-minute reminder and checks it after reload.
  The guest accepts and sees member controls. The captain can find the
  Remove button on hover or touch. The phone journey cancels removal and
  leaving, opens reactions and checks a multiline draft at reduced viewport
  height. Device keyboards are outside this simulation. The guest receives
  messages before and after a forced socket close. The captain confirms an AI
  suggestion and the guest sees the new activity. An expense paid by one
  person must split evenly.
  Completion must direct the captain to settlement first. Both sides confirm
  the transfer before the captain completes the trip.
- A captain replaces an expired link and shares a locally decoded QR with a non-friend.
  The visitor signs in, retries a failed preview, declines, then confirms membership.
  A second account sets up a profile before the captain revokes its invitation.
  These browser contexts use separate documentation IPs via the trusted BFF
  headers so they retain independent refresh limits. Only the isolated servers
  receive the ephemeral proxy secret.
- A captain splits a taxi among three of six travelers, retries after a failed
  request, and edits the group. A member can inspect the shares but cannot edit.
  A [second journey](expense-split.journey.ts) takes custom shares through
  editing, contributions and settlement with separate accounts.
- [Overview](budget.journey.ts) compares the budget with spending across accounts
  and clears obsolete amounts after failed reads. [Report tests](expense-report.journey.ts)
  check the CSV download and loss of access during export.
- A [long ledger](expense-ledger.journey.ts) with 60 expenses shows trip totals with
  the newest 50 rows, loads the rest on request and finds an older row by search.
- [Close-out](close-out.journey.ts) covers a concurrent checklist change, a
  pending proposal with no recorded expenses and a trip with outstanding
  transfers. The parties can finish confirming a payment after completion.
- [Captaincy](captaincy.journey.ts) verifies that management controls follow
  the confirmed successor and the former captain can leave. In [member removal](member-removal.journey.ts)
  a captain saves an offline itinerary and document, then removes a member who
  already left from a list without realtime updates. Both copies must remain. They are
  cleared only after the captain really loses access. On [My Trips](dashboard-access.journey.ts)
  a removed traveler loses the card and next action, including when the notice is lost
  with the connection. Filters, loaded pages, focus and a rejoined trip remain. [Checklist](checklist.journey.ts)
  covers preparation without itinerary days, resuming an unsent task after a
  Schedule lookup, assignment changes and retry after a lost response. A separate trip
  and account pair cover starting and cancelling the trip in both browsers.
- [Creating a trip](trip-submit.journey.ts) waits for a chosen place and a real cover upload,
  loses the committed response, cancels another cover and retries. Django must hold one trip.
- [Session recovery](session-recovery.journey.ts) spends the real refresh limit, reloads and
  waits for Django's `Retry-After` before the dashboard returns without signing in again.
- [Today](trip-today.journey.ts) uses the trip time zone. Other journeys cover
  [navigation](trip-navigation.journey.ts), [settings](settings.journey.ts),
  [AI draft review](ai-draft-review.journey.ts) and
  [itinerary changes after confirmation](itinerary.journey.ts).
- A member proposes a taxi fare for three of four travelers. The browser drops
  the first success response to check that retrying creates one proposal.
  The captain rejects that fare, then reviews a new one with exact shares and
  verifies the member's full contribution. A third proposal stays pending
  and locked outside the settlement. Both accounts reload to check permissions.
- The [receipt journey](receipt-scan.journey.ts) draws fictional JPEG and PNG receipts, runs
  the local Vietnamese and English models and retries a failed model load. It checks a corrected
  three-person split, lost responses, transfer of private review to the new captain, direct creation
  and cancellation. Chromium supplies files to the camera picker without using physical hardware.
- A captain creates a poll, retries after a lost response, votes and closes it.
  A second account votes, breaks a tie, reconnects and loses access after removal.
  A separate HTTP contract checks the tallies and denies a nonmember.
- [Documents](documents.journey.ts) checks private upload, activity linking and search.
  It decodes a generated QR before upload and after online and cold offline reads.
  It compares an 8 MiB PDF byte for byte, checks revocation across browsers, switches
  accounts and exercises encrypted replacement, simulated quota failure, failed unlock,
  ciphertext corruption, manual removal and reconnect. Cold launches close all tabs in
  the profile and reopen the manifest start URL with Chromium networking disabled.
- A separate user uploads five generated JPEGs and creates a video. An
  anonymous visitor opens its public page and reads an MP4 byte range through
  the BFF. Disabling the link must revoke that access.

[Web Push](push.journey.ts) uses the full Chromium binary in headless mode.
The headless shell denies notification permission. The runner creates disposable
keys. The test replaces subscription provisioning, sends a controlled Chromium
PushEvent with GoPlan tabs closed, checks the system notification through the
worker and dispatches a NotificationEvent. It captures the openWindow target and
navigates there through the real session and authorization checks. It does not
exercise an OS click, a live vendor or a physical device.

The fixtures seed verified accounts, completed profiles and friendships. Mail stays in memory.
A single Celery worker replaces only the model completion with deterministic
tool calls and runs the real video renderer at 320 × 180 and 10 fps.
The suite covers reminder configuration. Coverage excludes
scheduled delivery, email verification, external AI or mail, full-resolution rendering,
codec playback or browsers other than Chromium.

## CI evidence

[Web and Django](../../.github/workflows/web-backend.yml) runs six jobs per device for application changes. Two tests wait through real throttle windows. Their Playwright tags put each in its own job. Playwright divides the rest into four file-based shards per device, including HTTP contracts on desktop only. Each job gets a fresh stack with the fixtures for its suite, one worker, no retries and a 15-minute limit. The job summary lists elapsed times for build, containers and migrations, fixtures, startup and Playwright.

Use these commands from `frontend/` with the backend environment active.

| Command | Coverage |
| --- | --- |
| `pnpm test:e2e` | All projects on one fresh stack |
| `pnpm test:e2e --suite desktop` | HTTP contracts once and desktop journeys |
| `pnpm test:e2e --suite phone` | 375 px touch journeys |
| `pnpm test:e2e --suite phone --part 1/4` | A single CI partition. Use `trip` or `recovery` for a throttle window |
| `node e2e/check-suites.mjs` | Compare every CI partition with the full Playwright list without launching services |

Use `*.journey.ts` for browser tests and `*.contract.ts` for HTTP contracts. The first job verifies that the matrix from `check-suites.mjs --matrix` covers every test exactly once. Keep device-specific fixtures independent and retain the real throttle window in the two-person trip journey.

[Offline itinerary journeys](offline.journey.ts) use the existing Tokyo trips
and a real service worker. Playwright disconnects the browser context, closes
tabs and opens new ones at the manifest start URL, Schedule, Documents and Checklist.
The tests inspect the public cache allowlist, locked storage, expiry, focus on
relocking and account boundaries. Checklist data stays online only.
Standalone mode and connectivity are simulated. This does not install an OS app.
