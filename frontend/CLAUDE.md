# GoPlan Frontend — Claude Code Instructions

## 1. Scope

This file applies to `frontend/` and overrides root `CLAUDE.md` for frontend-specific behavior.

## 2. Stack

- Node 22, pnpm 11.9.0, Next.js 16, React 19, TypeScript 5, Tailwind CSS 4, shadcn/ui.
- Browser HTTP uses explicit Next.js Route Handlers. Keep the [BFF contract](README.md#choose-the-route-contract) aligned with Django and the web client.
- The browser obtains a one-use ticket through the BFF, then connects to ASGI at `/ws/realtime`. [Trip updates](README.md#realtime-and-trip-reads) trigger authorized reads. Preview data cannot authorize writes.

## 3. Commands

Run from `frontend/` after [local setup](../README.md#local-development). Start the development server with `pnpm dev`. For the [web checks](README.md#local-checks), run the following.

```sh
pnpm lint
pnpm exec tsc --noEmit
pnpm test --maxWorkers=2 --minWorkers=1
pnpm build
```

Follow the [browser guide](e2e/README.md) before `pnpm test:e2e`. It runs the real web HTTP contracts and Chromium journeys on desktop and 375 px touch.

## 4. Code Conventions

- TypeScript strict mode — no `any`, no unsafe assertions.
- Named exports by default (except Next.js page/layout conventions).
- PascalCase: components, types, interfaces.
- camelCase: functions, hooks, variables.
- Absolute imports with `@/` where configured.
- Business logic must not live in presentation components.
- Mobile-first: base styles target mobile (375px+), use `sm:`, `md:`, `lg:` breakpoints for larger screens. All new components must be usable on mobile.

## 5. Skill Usage

Check the session's available skills and the project-root `.agents/skills/` directory when present.

### vercel-react-best-practices (default)
- **When**: any React/Next.js implementation, review, or refactor work — components, server/client boundaries, route handlers, data fetching, hydration, rendering performance, bundle optimization.

### Impeccable (web design and review)
- Read [product priorities](../PRODUCT.md) and [design decisions](../DESIGN.md) before web UI work. Use the [local skill and reference site](../tools/design-system/README.md) for visual or interaction changes.
- Follow the [navigation decision](../DESIGN.md#navigation-decision) over archived examples. The [pilot](../tools/navigation/README.md) includes unapproved alternatives. Test Planning and Ongoing on desktop and at 375 px. This guidance applies to web only.
- For owner-confirmed feedback, update the relevant shared rule and verify it in the affected flow. Keep one-off observations and experiments in the pilot notes.

### vercel-composition-patterns (add when needed)
- **When**: component API design, refactoring boolean-prop-heavy components, compound components, context/provider structure, reusable UI primitives.

### web-design-guidelines (on request)
- **When**: explicit UI/UX/accessibility/design review tasks — not a mandatory step for every implementation.

### vercel-react-native-skills (do not use here)
- Belongs to `mobile/` (React Native app). Not applicable to this web frontend.

### Skill Rules
- Use the minimal set of skills that fit the task.
- Start with `vercel-react-best-practices` for implementation work.
- Add others only when their specific domain is part of the task.
- Skills guide new code — they do not force refactoring of working code.
