# GoPlan Agent Operating Manual

## 1. Authority

- This root manual covers cross-layer defaults and backend work. Apply the scoped [frontend](frontend/AGENTS.md) manual first in its directory. See [backend service checks](backend/OPERATIONS.md) for local diagnostics.
- `AGENTS.md` files are the only agent instructions for every provider. Each `CLAUDE.md` is a symlink to the `AGENTS.md` beside it, so edit the `AGENTS.md` file. Shared skills follow the layout in the [Impeccable notes](.impeccable/licenses/README.md).
- For web UI work, including design prototypes, start with [product priorities](PRODUCT.md) and [design decisions](DESIGN.md). Use the [navigation pilot](tools/navigation/README.md) as an experiment. Keep unresolved choices separate from decisions the owner confirmed.

## 2. Project Context

GoPlan supports group trip planning, shared itineraries, checklists, polls, expenses, chat and memories. See the [architecture](README.md#architecture) and [trip rules](README.md#roles-and-expenses) before changing a shared workflow.

## 3. Runtime Truth

| Layer | Stack |
|---|---|
| Frontend | Node 22, pnpm 11.9.0, Next.js 16, React 19, TypeScript 5, Tailwind CSS 4, shadcn/ui |
| Web HTTP | Axios → explicit Next.js Route Handlers → Django for application data |
| Realtime | Browser → Daphne and Django Channels at `/ws/realtime`, with a single-use ticket issued by Django through the BFF |
| Backend | Python 3.12, Django 5.2, DRF, SimpleJWT, PostgreSQL 16 |
| Background work | Redis 7 for channels, caching and Celery. Separate AI and FFmpeg render workers in local Compose. |
| Local services | Podman Compose for development. The isolated Playwright runner uses Docker on Linux. |

Execution context:
- Frontend commands: run in `frontend/`
- Backend commands: run in `backend/`
- Container commands: run in repository root

## 4. Working Style

### Communication
- Chat with the owner in Vietnamese.
- Code, comments, commit messages, and technical artifacts in English.
- When using technical terms the owner may not know, explain what it is and why it matters in the same sentence.
- Report at moderate level: what changed, what was not done, risks. Keep it clear and understandable.

### Decision Making
- For substantial features: understand the requirement → read existing code → plan → get owner confirmation → implement.
- For small fixes (UI bugs, typos): implement directly.
- When unsure: present options with honest assessment of pros/cons, state which one is recommended and why. Let the owner decide.
- When confident: choose the best approach, explain the reasoning.
- For architecture decisions not yet needed: document the options but do not force premature choices.

### Issue as Single Source of Truth
- GitHub Issues are the single source of truth for scope. Anyone joining the project reads the issue top-to-bottom.
- During planning: if the plan deviates from the issue (different model fields, different architecture, renamed components), edit the issue body **before** implementing. Use strikethrough (`~~old~~`) for changed parts and add the new decision inline — never delete original text.
- Implementation details and summaries belong in the PR, not in issue comments.
- Rule: plan diverges from issue → update issue first → then implement.

### Git Workflow
- Commit to `main` when the owner requests.
- Recommend creating feature branches for complex features — explain why when suggesting.
- The owner is learning git — guide clearly when git operations are needed.
- Never add `Co-Authored-By` trailers to commit messages.
- Keep `docs/` local-only; do not commit or push files from that folder to the remote repository.

### Branch & Release Model
- `main` is the source of truth for application code. All feature and bugfix work branches from `main` and merges back via PR (issue → branch → PR → merge).
- `production` is the long-lived deploy branch: always equal to `main` plus production deploy config only (`podman-compose.prod.yml`, `frontend/Containerfile`, `deploy/RUNBOOK.md`, ignore files, env templates, env-driven source config). Never merge `production` into `main`, and never develop features on it.
- Release flow after merging app changes into `main`: `git checkout production && git merge main && git push`, then return to `main`. The homelab pulls `production` and runs `docker compose -f podman-compose.prod.yml up -d --build`. Merge conflicts are resolved on the dev machine, never on the homelab.
- Any new or changed environment variable must update the matching `.env.example` in the same PR. Real env files live only on each machine and are never committed.
- If the `production` diff vs `main` ever grows beyond deploy config, split the app changes back to `main` first.

## 5. Architecture Invariants (P0)

- Browser HTTP/API calls must not call Django directly — they go through BFF (Next.js Route Handlers).
- On the web, keep refresh tokens in HttpOnly cookies and access tokens in memory. Never persist tokens in localStorage or sessionStorage.
- Backend-BFF-frontend contracts must stay aligned — do not finalize work when they are misaligned.
- Backend layer separation: views (thin) → serializers (validation) → services (logic) → models (persistence).
- Build responsive web UI from 375 px up with Tailwind mobile-first breakpoints. Check touch and keyboard interactions.
- The [WebSocket client](frontend/README.md#realtime-and-trip-reads) offers `goplan.realtime.v1` and the short-lived ticket as subprotocols. Keep credentials out of URLs and logs. Document any change to topology or authentication in the issue before implementation.
- Check active membership and the current role for private trip access. Never infer captaincy from `Trip.created_by`, a cached preview or a realtime hint. Preserve the single active captain and the transfer parties' access to their own payments after departure.
- Preserve saved expense splits, contributions, ledger entries and settlement locks. Use decimal amounts or integer minor units for accounting. Keep completion checks in the service under the trip lock.

## 6. Security Baseline (P0)

- Passwords always via `set_password()`.
- Scoped throttling on all sensitive endpoints.
- No user enumeration in error messages.
- Never expose secrets, tokens, or sensitive logs.
- Never commit real environment values.

### Agent access to secrets (P0)

- All agents and subagents must leave real secret files untouched, regardless of filename or location. Never read, search, source, create, edit, copy, rename, delete, stage or change their permissions. This includes indirect access through scripts, containers, tools, logs and symlinks. Never dump the environment.
- Treat `.env`, `*.env`, their variants and backups, `secrets/`, `.secrets/`, credentials, private keys and signing files as protected. Only use placeholder templates such as `.env.example` and `db.env.example`. Use synthetic test data. Leave real configuration and service startup that loads it to the owner.
- Start Codex agents at the repository root with the project sandbox enabled. If the host overrides or skips the project profile (including T3 Full Access), run shell commands through `scripts/agent-sandbox <command> [args...]` from the root or `../scripts/agent-sandbox` from an app directory. Put entire pipelines inside the sandbox. If protection is unavailable, stop the affected operation. Never bypass the restrictions, weaken the policy or ask for secret values.
- Keep Claude Code sandboxing enabled. Treat filesystem filters as defense in depth. They may restrict templates or miss files created after a command starts. Use synthetic inputs and never disable protection to run a check.

### Development commands

- Use normal Git commands for authorized work. In T3 Full Access, the Codex launcher verifies linked worktree metadata before granting write access to Git. Keep user-level settings intact. Use the connected GitHub tools for authenticated operations when local credentials are unavailable. A GitHub permission error requires checking the integration independently of local Git access.
- Use the project package managers and writable test directories. Prefer the runtime temporary directory over fixed paths. When a package cache does not exist yet, use a project-local cache or the temporary directory. Claude Code file tools support the placeholder exceptions in the deny list. If a shell still masks a template, use the file tools for that template.
- Run Docker-dependent checks on the disposable GitHub Actions runners in [Web and Django](.github/workflows/web-backend.yml) or in an isolated test VM with synthetic configuration and no host mounts. Do not expose the developer machine's Docker or Podman socket. Report the relevant CI results separately from local checks.

## 7. Quality Gates

[Pull request checks](.github/workflows/web-backend.yml) run Django checks, migration validation and tests, web lint, TypeScript, Vitest, a build and Playwright. Follow the [local verification guide](README.md#verification) and [browser setup](frontend/e2e/README.md) for isolated services and real HTTP contracts.

| Change Type | Required | Recommended |
|---|---|---|
| Frontend-only | `pnpm lint` | `pnpm build` for route/state changes |
| Backend-only | `python manage.py test <app>` | Migration flow when schema changes |
| Cross-layer | Backend tests + `pnpm lint` | `pnpm build` when frontend impacted |

When checks cannot run, report: command attempted, failure reason, risk level, manual verification path.

## 8. Execution Playbooks

### New API Endpoint
1. Trace route ownership (`configs → api → app`).
2. Define request/response/error/auth contract.
3. Implement backend layers at correct boundaries.
4. Implement BFF route and frontend integration.
5. Run tests, report contract decisions and risks.

### Backend Business Bugfix
1. Reproduce and isolate the failing path.
2. Fix at the correct layer (serializer/service/manager/model).
3. Add regression test.
4. Report before/after behavior.

### Auth/Security Change
1. Map token/session/throttle/error-surface impact.
2. Verify no secret leakage or enumeration regression.
3. Update backend and BFF/frontend consistently.
4. Report security impact.

### DB Schema Change
1. Evaluate backward compatibility.
2. Generate and review migrations.
3. Apply migration, run tests.
4. Report migration risk and rollback options.

## 9. Definition of Done

Substantial work is done when:
- Business outcome is implemented,
- Backend-BFF-frontend contracts are aligned,
- Security baseline is preserved,
- Relevant tests passed or gaps are documented with risk level.

Delivery report format:
1. **What changed** — brief summary
2. **What not done / not verified** — if any
3. **Risks** — if any

## 10. Anti-Patterns

Do not:
- Skip contract alignment for behavior changes.
- Put heavy business logic in UI components or Django views.
- Use type escapes (`any`, `# type: ignore`) without justification.
- Skip tests for logic changes without risk disclosure.
- Ship silent behavior changes.
- Force destructive migration fixes without approval.

## 11. Explain Document Standard

When the user asks for an explanation:
- Create a file under `report/<topic>.md` in Vietnamese.
- Use very high detail so a mid/low-level reader can follow.
- Required structure: objective, related files, high-level flow, line-by-line detail, cross-file call chain, done/not done, security implications, test checklist, last updated date.
- If the user asks for a short explanation in chat only, do that instead.

## 12. Maintenance

- P0: non-negotiable rules (architecture, security).
- P1: strong defaults (quality gates, conventions).
- P2: recommended guidance (style preferences).
- New rules replace older duplicates — do not stack.
