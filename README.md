# GoPlan

GoPlan is a shared workspace for planning a group trip, recording costs and settling up.

![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)
![Django](https://img.shields.io/badge/Django-5.2-092E20?logo=django&logoColor=white)
![DRF](https://img.shields.io/badge/DRF-API-A30000?logo=django&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
[![Live Demo](https://img.shields.io/badge/Live_Demo-goplan.quangmin.me-black?logo=googlechrome&logoColor=white)](https://goplan.quangmin.me)

[Architecture](#architecture) · [Roles and expenses](#roles-and-expenses) · [Local development](#local-development) · [Verification](#verification)

## Overview

A captain creates a trip and invites friends or shares a revocable invitation link. Members can follow the itinerary in the trip's time zone, vote in polls, complete assigned checklist tasks, chat and propose expenses. The group can review costs and transfers before and after the trip.

- **Accounts and friends.** Verify an email address, set up a profile and find friends by identity tag. Friend requests and invitations have separate acceptance flows.
- **Planning.** Overview shows the next steps for the trip's current status. The timeline supports custom activity types, assignees, locations and reminders.
- **Money.** Choose who shares an expense, preview each amount and compare spending with the trip budget. The expense report includes a CSV download. Transfers record what travelers report sending and receiving. GoPlan does not move funds.
- **Chat and assistance.** Trip chat supports history, reactions and realtime updates. Mention `@GoPlanAI` for advice or an action draft. Editing a draft and confirming an action are separate operations.
- **Memories.** Members can upload photos and request a highlight video. A public video link can be revoked independently of private trip access.

The screenshots and diagrams below illustrate selected flows. The [web guide](frontend/README.md) maps the current implementation to source files.

## Screenshot Tour

<details open>
<summary><strong>Trip Dashboard & Workspace</strong></summary>
<br>

| | |
|---|---|
| ![Dashboard](.github/assets/readme/screenshots/dashboard.webp) | ![Trip Overview](.github/assets/readme/screenshots/trip-overview.webp) |
| My Trips dashboard after creating a trip | Trip Overview — itinerary summary, budget, members |

![Members](.github/assets/readme/screenshots/members.webp)
<p align="center"><em>Members tab — captain role plus pending friend invitations</em></p>

</details>

<details>
<summary><strong>Timeline & Itinerary Planning</strong></summary>
<br>

| | |
|---|---|
| ![Timeline](.github/assets/readme/screenshots/timeline.webp) | ![HERE Maps](.github/assets/readme/screenshots/here-maps.webp) |
| Day 1 timeline with the first activity added and a live time-tracking indicator | HERE Maps integration for activity locations & directions |

</details>

<details>
<summary><strong>Expenses & Settlement</strong></summary>
<br>

| | |
|---|---|
| ![Settlement](.github/assets/readme/screenshots/expenses-settlement.webp) | ![Transfers](.github/assets/readme/screenshots/expenses-transfers.webp) |
| Finalizing settlement across trip expenses | Peer-to-peer transfer breakdown |

</details>

<details>
<summary><strong>Realtime Chat & GoPlanAI</strong></summary>
<br>

![Chat with GoPlanAI](.github/assets/readme/screenshots/chat-goplanai.webp)
<p align="center"><em>Asked in chat, GoPlanAI drafts three Day 2 activities — the captain reviews Confirm/Cancel on each before anything is saved</em></p>

![GoPlanAI expenses](.github/assets/readme/screenshots/goplanai-expense.webp)
<p align="center"><em>GoPlanAI answering questions about live trip data and proposing a new expense for confirmation</em></p>

</details>

<details>
<summary><strong>Photos & Memory Videos</strong></summary>
<br>

| | |
|---|---|
| ![Photos grid](.github/assets/readme/screenshots/photos-grid.webp) | ![Photo viewer](.github/assets/readme/screenshots/photos-lightbox.webp) |
| Trip photo gallery | Fullscreen photo viewer |

| | |
|---|---|
| ![Memory video](.github/assets/readme/screenshots/memory-video-player.webp) | ![Share memory](.github/assets/readme/screenshots/memory-share.webp) |
| Auto-generated highlight video with Ken Burns + crossfade | Public share link for a memory video |

</details>

<details>
<summary><strong>Friends & Profile</strong></summary>
<br>

| | |
|---|---|
| ![Friends](.github/assets/readme/screenshots/friends.webp) | ![Avatar crop](.github/assets/readme/screenshots/profile-avatar.webp) |
| Friend list after accepting a request | Client-side avatar cropping |

</details>

## Architecture

The browser calls the Next.js backend for frontend (BFF) through same-origin Route Handlers. A WebSocket connects separately to Django ASGI. The diagram shows application traffic on `main`. Deployment and public network configuration are separate.

```mermaid
flowchart LR
    Web["Browser"] -->|HTTP /api| BFF["Next.js Route Handlers"]
    BFF -->|HTTP| API["Django REST Framework"]
    Web -->|WebSocket /ws/realtime| WS["Django Channels"]
    BFF -->|Optional location search| HERE["HERE"]
    API --> DB[("PostgreSQL")]
    WS --> DB
    API --> Redis[("Redis")]
    WS --> Redis
    Redis -->|Celery jobs| Workers["AI and video workers"]
    Workers --> DB
    Workers -->|AI requests| Model["DeepSeek"]
    Workers -->|FFmpeg| Files[("Media storage")]
    API --> Files
```

| Boundary | Responsibilities |
|---|---|
| [Web](frontend/README.md) | Next.js 16, React 19, TypeScript 5, Tailwind CSS 4 and shadcn/ui. Axios calls explicit BFF endpoints. Access tokens stay in memory and the refresh token stays in an HttpOnly cookie. |
| [Django API](backend/api/urls.py) | Python 3.12, Django 5.2, DRF and SimpleJWT. Views handle HTTP, serializers validate input and services check permissions and apply changes in PostgreSQL 16. |
| [Realtime](backend/configs/asgi.py) | Daphne serves ASGI. Channels uses Redis 7 for events. The browser obtains a single-use ticket through the BFF and offers it alongside `goplan.realtime.v1` during the WebSocket handshake. |
| [Background work](podman-compose.yml) | Redis also backs caching and Celery. The default worker handles AI jobs. A separate worker consumes `memory_render` with concurrency one. The local scheduler dispatches reminders and recovers stalled AI and render work. |

[Trip subscriptions](frontend/features/trips/application/trip-tab-sync.ts) treat lifecycle, membership, poll, checklist, timeline and expense events as prompts to re-read authorized data. Django publishes [invalidation hints](backend/realtime/trip_tabs.py) after commit. A cached preview can speed up navigation but cannot authorize a write. Before delivery, the server [rechecks each session](backend/realtime/services.py) and active membership.

For ordinary user messages and AI typing indicators, [concurrent sockets](backend/chat/delivery.py) in one event loop can share a query until the database thread starts it. The query also checks current chat eligibility and, for messages, whether the message still exists in the trip, is undeleted and is visible to each viewer. Each socket checks its own session version. Later pushes read again. Chat pushes carry the payload built when the change was published and are personalized in memory. Only messages with AI drafts are reloaded per viewer. Clients keep the higher `change_sequence`, so a late push cannot replace newer state.

[AI confirmation rules](backend/ai/action_types.py) depend on the requested action. Captain-managed edits require the current captain. Transfer actions belong to the payer or recipient. Activity status updates use the activity's permissions. The server checks the action again at confirmation.

[Private documents](backend/documents/README.md) keep original tickets and bookings in separate PostgreSQL tables. Only the uploader can share a document with active members or remove it.

[Memory services](backend/memories/memory_video_services.py) own trip access and sharing. [Jobs](backend/memories/memory_video_jobs.py) enqueue after commit, claim attempts and recover overdue work. [Storage](backend/memories/memory_video_storage.py) stages photos and saves output for the current attempt. [Streaming](backend/memories/memory_video_streaming.py) supports byte ranges. The public path requires an active share.

## Roles and expenses

### Captain and participants

The active `TripMember` row determines who can manage a trip. `Trip.created_by` records who created it. A [captaincy transfer](backend/trips/services/captaincy.py) checks the current and target membership IDs and trip timestamp, then swaps the roles in one transaction. The successor must be an active member with an active account, verified email and completed profile. The former captain becomes a member. Completed and cancelled trips cannot transfer captaincy.

The current captain of an open trip can [cancel a pending invitation](backend/trips/services/invitations.py), including one a former captain sent. Cancellation takes the trip lock, so it serializes with acceptance. The invitee is not notified. Their invitation notification shows the cancelled status on the next read, and accepting or declining returns 409 `INVITATION_CANCELLED`.

The captain chooses participants for each expense. Omitting `participant_ids` on creation selects all active members. An explicit selection uses distinct active user IDs and must include the collector. The [expense service](backend/expenses/services.py) saves each participant's identity and share, so later changes to the roster leave the original allocation intact.

### Splits and contributions

The [web preview](frontend/features/trips/domain/expense-split.ts) and Django reconcile shares in integer minor units. VND, JPY and KRW use whole units. USD uses cents. Participants start in membership order by join time and membership ID. Edits use the saved order until the group changes.

| Split | Rule |
|---|---|
| `EQUAL` (default) | Divide evenly. Give one remaining unit to each of the first participants in order until none remain. |
| `PERCENTAGE` | Enter nonnegative percentages totaling 100 with up to two decimal places each. Assign leftover units by largest fractional remainder, breaking ties in participant order. |
| `AMOUNT` | Enter one nonnegative amount per participant at the currency's precision. The sum must equal the expense total. |

For example, USD 10.01 at 25%, 37.5% and 37.5% becomes USD 2.50, 3.76 and 3.75. The second traveler receives the final cent because the last two have equal remainders.

Replacing a split requires `expected_updated_at`. A total-only change can reuse saved percentages. Changing a fixed total or changing the participants of a custom split requires an explicit allocation. A participant with a positive contribution must stay in the expense until that contribution is corrected. Changes are recorded in the expense ledger.

A member's [outlay proposal](backend/expenses/proposals.py) is visible to that member and the captain. Approval rechecks the group and currency, creates one expense with the proposed split and records the proposer's full contribution. Pending and rejected proposals add nothing to spending.

### Budget, report and transfers

- **Spending** is the sum of recorded expense totals in the trip currency, including approved proposals once. Overview compares the dashboard's `summary.total_amount` with `budget_estimate`. Without an estimate the card still shows spending. With a zero budget any positive cost is over budget. Only the captain can edit the estimate on an open trip.
- **Net per traveler** equals contributions minus assigned shares minus any surplus held as collector. Positive means receivable and negative means payable. For a USD 10.20 expense shared equally by two travelers, a collector who pays USD 12.20 holds USD 2.00 in surplus and is due USD 5.10.
- **Report and CSV** use the same accounting data. Active members can see former participants' historical amounts. Downloading rechecks access and builds a [UTF-8 CSV](frontend/features/trips/domain/expense-report.ts) in the browser. It quotes text, guards against spreadsheet formulas and uses separate expense, person and transfer columns. Sum the Cost column for spending.
- **Settlement** requires every recorded expense to be funded. Finalizing locks expenses and proposal decisions and calculates transfers from net balances. The payer marks a transfer sent, then the recipient confirms receipt. These marks leave spending and net amounts unchanged. Reopening requires an open trip with no transfer activity. Former members retain access to their own transfers through My payments.

The planner minimizes transfers for up to 16 nonzero balances. For larger groups, it uses exact pairs if every balance has a match within the transfer limit and a greedy plan otherwise.

### Completing a trip

The captain opens a [close-out review](backend/trips/services/close_out.py) for an ongoing trip. It shows missing funds, settlement and transfer status, pending proposals and invitations, itinerary and checklist progress, and links to the report and memories. A trip with expenses needs a finalized settlement. A trip without expenses can finish directly.

The web client sends the reviewed revision with the final confirmation. [Completion](backend/trips/services/lifecycle.py) rechecks the role, status and settlement under the trip lock. A changed review requires another look. Completion cancels pending invitations and locks pending proposals without approving them. It never finalizes settlement, sends money or starts a video. Unfinished tasks, activities and transfer confirmations do not block completion. Active members can revisit the summary, and transfer parties can still confirm payments.

## System Design

These UML diagrams show selected use cases and sequences. Use the service links above for current permissions and accounting rules.

<details>
<summary><strong>Use Case Diagrams</strong> (actor hierarchy + 8 functional domains)</summary>
<br>

| | |
|---|---|
| ![Actors](.github/assets/readme/diagrams/usecase-actors.png) | ![Account](.github/assets/readme/diagrams/usecase-account.png) |
| Actor hierarchy — account/profile states and per-trip roles | Account and authentication |
| ![Friends](.github/assets/readme/diagrams/usecase-friends.png) | ![Trips](.github/assets/readme/diagrams/usecase-trips.png) |
| Friends and social graph | Trip management: creation, membership, lifecycle |
| ![Timeline](.github/assets/readme/diagrams/usecase-timeline.png) | ![Expenses](.github/assets/readme/diagrams/usecase-expenses.png) |
| Timeline planning and activity scheduling | Expenses and settlement |
| ![Chat](.github/assets/readme/diagrams/usecase-chat.png) | ![AI](.github/assets/readme/diagrams/usecase-ai.png) |
| Realtime chat | GoPlanAI assistance and action-draft confirmation |
| ![Memories](.github/assets/readme/diagrams/usecase-memories.png) | |
| Photos and memory videos | |

</details>

<details>
<summary><strong>Sequence Diagrams</strong> (11 core interaction flows)</summary>
<br>

| Diagram | Flow |
|---|---|
| ![SD-01](.github/assets/readme/diagrams/sd01-auth.png) | **SD-01** — Login and protected-request token refresh |
| ![SD-02](.github/assets/readme/diagrams/sd02-websocket.png) | **SD-02** — WebSocket ticket issuance and realtime connection |
| ![SD-03](.github/assets/readme/diagrams/sd03-trip-invite.png) | **SD-03** — Trip creation, invitation, and acceptance |
| ![SD-04](.github/assets/readme/diagrams/sd04-member-remove.png) | **SD-04** — Member removal and chat kicked event |
| ![SD-05](.github/assets/readme/diagrams/sd05-timeline-reminder.png) | **SD-05** — Timeline activity creation and reminder dispatch |
| ![SD-06](.github/assets/readme/diagrams/sd06-settlement.png) | **SD-06** — Expense settlement finalize, reopen, and transfer marks |
| ![SD-07](.github/assets/readme/diagrams/sd07-chat-ai.png) | **SD-07** — Chat message with a GoPlanAI mention |
| ![SD-08](.github/assets/readme/diagrams/sd08-ai-confirm.png) | **SD-08** — AI action-draft refinement and confirmation |
| ![SD-09](.github/assets/readme/diagrams/sd09-photo.png) | **SD-09** — Photo upload and asset download |
| ![SD-10](.github/assets/readme/diagrams/sd10-memory.png) | **SD-10** — Memory-video render and public sharing |
| ![SD-11](.github/assets/readme/diagrams/sd11-notification.png) | **SD-11** — Notification delivery and read synchronization |

</details>

## Local development

For a clean verification run without any environment files, use the [disposable browser stack](frontend/e2e/README.md). To develop interactively, use the local Compose file and start Next.js on the host.

### Start the local services

Use Node 22 from [.nvmrc](.nvmrc), pnpm 11.9.0 from [package.json](frontend/package.json) and Podman with a Compose provider. From the repository root, copy only missing files.

```sh
cp -n backend/.env.example backend/.env
cp -n backend/db.env.example backend/db.env
cp -n frontend/.env.example frontend/.env.local
```

Keep these files private and untracked. Set a local Django secret key and match the database name, user and password between the two backend files. Keep the Compose service names for PostgreSQL and Redis. Leave external provider keys empty and HERE search disabled for offline work. Use only disposable development data. The backend applies migrations on startup.

Run Compose from the repository root. With Docker Compose, replace `podman compose` with `docker compose` and keep the explicit filename. To validate the configuration without starting services, run `docker compose -f podman-compose.yml config --quiet`.

```sh
podman compose -f podman-compose.yml up --build
```

In another terminal, start at the repository root.

```sh
cd frontend
pnpm install --frozen-lockfile
pnpm dev
```

Visit `http://localhost:3000`. Register a local account and open Mailpit at `http://localhost:8025` for the verification email. Django listens on port 8000. See [service checks](backend/OPERATIONS.md) for readiness, queues and recovery.

### Agent access to local configuration

Agents can run development commands directly, including Docker and Podman. Keep real credentials out of development containers. The [dotenv hook](.codex/guard_env.py) checks explicit file references in shell commands for Codex and Claude Code. In Codex, review and trust the project hook via `/hooks` before relying on it. Templates ending in `.env.example` remain available.

Codex uses the permissions granted by the host, such as T3 Code or your local Codex settings. The project configuration only adds the hook and defines no filesystem sandbox, so a command can still read a dotenv file it reaches indirectly. The hook cannot detect files loaded implicitly by a program, such as Compose or a framework reading its own environment file.

### Verification

[Web and Django](.github/workflows/web-backend.yml) [selects checks](tools/ci/checks.py) for each pull request to `main`. Web and Django changes run their respective checks plus all browser partitions. CI changes run every job. Unknown paths or an empty comparison run the full application checks. Known documentation changes alone only need selection and the final **CI Gate**. Every push to `main` runs every job, so PRs that pass alone but break together are caught after merging. A newer push to a pull request cancels its older run, but runs on `main` are never cancelled. The gate verifies that every selected job succeeded and every unselected job was skipped. If branch protection is enabled, require the stable **CI Gate** check so path-specific jobs can be skipped. Merging to `main` does not deploy it.

| Job | Local verification |
|---|---|
| Django | From `backend/`, run the commands below with Python 3.12, [requirements](backend/requirements.txt), FFmpeg, a disposable PostgreSQL 16 database and Redis 7. |
| Web | From `frontend/`, run [lint, type checking, Vitest and the Next.js build](frontend/README.md#local-checks). |
| Browser journeys | Follow the [Linux setup](frontend/e2e/README.md) and run `pnpm test:e2e` from `frontend/`. The full local run covers the same tests as the parallel CI jobs. |
| Design prototypes | For changes to the [design lab](tools/design-system/README.md) or [navigation pilot](tools/navigation/README.md) and their shared Node or Playwright setup, serve the shared reference sites and run both verification scripts as documented. |
| Benchmark tests | For benchmark or shared runner changes, use the [benchmark setup](tools/benchmarks/README.md) and run `python -m unittest discover -s tools/benchmarks`. |

Run `python3 -m unittest discover -s tools/ci` from the repository root to check job selection and the gate. To inspect the pull request plan for a committed branch, run `BASE_SHA=$(git merge-base HEAD origin/main) python3 tools/ci/checks.py`. CI compares the PR merge commit with its base and includes both paths of a rename. Set `GITHUB_EVENT_NAME=push` to see the full plan used on `main`.

For a focused test on a disposable local Compose stack, use the backend container's configured environment. Run this command from the repository root.

```sh
podman compose -f podman-compose.yml exec backend python manage.py test expenses --noinput --settings=configs.ci_settings
```

To reproduce the full Django job on the host, start in `backend/` with the virtual environment active. Django reads process environment variables. Use the workflow's local service settings and fresh database credentials. The database user needs permission to create the test database. Keep migration and cache targets separate from shared services.

```sh
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py migrate --noinput
python manage.py test --noinput --settings=configs.ci_settings
```

[Performance measurements](tools/benchmarks/README.md) run separately from the pull request jobs. The [web release preflight](tools/web_release/README.md) covers compatibility and rollback planning.

## Project layout

- [backend](backend/) contains Django apps, ASGI configuration, Celery tasks and test fixtures.
- [frontend](frontend/) contains the responsive web app, BFF routes and Playwright checks.
- [README assets](.github/assets/readme/) contain screenshots and design diagrams.
- [Local Compose](podman-compose.yml) defines the development services. Keep local notes in `docs/` out of Git.

## Roadmap

- **Expanded AI capabilities** — location-aware itinerary suggestions, budget-conscious expense analysis, and multi-step planning within a single conversation.
- **Richer notifications** — realtime notifications for expense changes, memory-video render completion, and chat `@mentions`.
- **Object storage for media** — an S3-compatible backend for trip photos and rendered videos, enabling horizontal scaling.
- **Observability** — structured log aggregation, a metrics dashboard, and automated backup scheduling.
