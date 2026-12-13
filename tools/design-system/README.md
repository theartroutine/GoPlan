# GoPlan Web design reference

Use the [shared server instructions](../navigation/README.md#try-it) to serve this lab and the Phase 2D prototype on loopback. Open [Motion](http://127.0.0.1:41871/design-system/#motion), [Navigation](http://127.0.0.1:41871/design-system/#navigation) or [Trip preview](http://127.0.0.1:41871/navigation/#/hoi-an/overview). All examples use synthetic data in memory. Reload to reset them. The sites have no connection to Django, the BFF, analytics or a production account.

For a standalone component lab, run the following command from the repository root.

```sh
python3 -m http.server 41861 --bind 127.0.0.1 --directory tools/design-system
```

Open [Motion on port 41861](http://localhost:41861/#motion). Trip links from this address open [the prototype on port 41871](http://localhost:41871/navigation/), so keep the shared server running for those links. Stop each server with Ctrl+C. The old [Phase 1 archive](http://127.0.0.1:41871/design-system/#trip) stays available for regression checks only.

## Review sequence

1. Try Standard, Spring and Linear at the same duration. Replay after changing the slider. Reduce overrides the preview, and the operating system's reduced-motion setting always wins. Comparison settings only affect the Motion lab.
2. Compare the Vietnamese specimen and amount columns in light and dark. Edit a stop, test an invalid value, and press Escape in a confirmation. Verify focus returns to its trigger.
3. In Trip preview, check the approved desktop B layout with global links above the workspace and all ten trip tabs in the left rail. Check the 21:30 meeting at Cầu An Hội in Hội An. Switch to Đà Lạt to plan an empty day.
4. Try the proposed [compact mobile layout](http://127.0.0.1:41871/navigation/?phone=compact#/hoi-an/overview). At 850 px and below, Overview, Timeline, Expenses and Chat stay visible. Open Menu to find Polls, Checklist, Documents, Members, Photos and Memories in one sheet. Start a draft in [Chat](http://127.0.0.1:41871/navigation/?phone=compact#/hoi-an/chat), check Timeline and return. Follow the [task guide](../navigation/README.md#2d-review-one-task-at-a-time) to check the other routes.

The 375 px control constrains content width. Native dialogs and popovers use the browser viewport. Check a real 375 px viewport and verify the keyboard and system insets on a device before release.

With the shared server running, use the project’s existing frontend Playwright dependency and Google Chrome for regression checks. If dependencies are missing, use the normal frozen pnpm install inside `frontend/`. The test takes an optional existing screenshot destination outside the served directory. Append `--standalone` to check links from port 41861 with both servers running.

```sh
node tools/verify-design-system.cjs
```

## Impeccable in a new worktree

The three project skill distributions are versioned with GoPlan. A normal checkout needs no skill installation, hooks, global changes or submodule initialization. Start a fresh agent session at the repository root and trust the project only after reviewing it. The first CLI invocation can download the matching engine and verify its checksum. See [source and notices](../../.impeccable/licenses/README.md).

| Provider | Project path | Fresh session check |
| --- | --- | --- |
| Codex | `.agents/skills/impeccable` | Check the repo entry in the skills list, then invoke `$impeccable`. |
| Claude Code | `.claude/skills/impeccable` | Confirm Impeccable appears in the skill catalog and use `/impeccable`. |
| Antigravity / Neon | `.agent/skills/impeccable` | Confirm the workspace skill is listed and invoke Impeccable by name. |

Have each agent identify the local skill path and the Planning/Ongoing priority in [PRODUCT.md](../../PRODUCT.md). For design work read [DESIGN.md](../../DESIGN.md), the relevant reference example and the existing frontend implementation. Keep project rules outside the provider bundles. The checkout does not register global settings or automatic hooks.

To keep the CLI engine cache inside the worktree, use the following shell function in the repository root. The launcher verifies its platform download on first use. Use the matching provider path when invoking its launcher. Project telemetry is disabled.

```sh
goplan_impeccable() {
  HOME="$PWD/.impeccable/runtime" IMPECCABLE_HOME="$PWD/.impeccable/runtime" DO_NOT_TRACK=1 \
    .agents/skills/impeccable/scripts/impeccable "$@"
}
goplan_impeccable context --target tools/design-system/index.html
goplan_impeccable detect --json --changed
```

The optional `python3 tools/install-impeccable.py` maintenance command (Python 3.12+) compares the three source trees to a digest-pinned upstream archive and restores missing bundles. It refuses to replace changed copies. To upgrade, review the source and license changes, update the revision and SHA-256 in the script, then generate the new bundles in a clean temporary directory with the same `tools/` layout. Review that diff separately, including any new launchers and checksum changes. Recheck discovery and context in all three providers. Exclude local reports, the runtime cache, binaries, hooks and captures from commits.

## Hand-off to production

Map the examples to the established frontend primitives before implementing each approved flow.

| Reference | Current integration point | Preserve |
| --- | --- | --- |
| Palette, typography, radius | [globals.css](../../frontend/app/globals.css) | Theme roles and dark mode. Map semantic values before replacing styles. |
| Controls and dialogs | [shared UI](../../frontend/shared/ui) | Native keyboard behavior, focus return, form errors, unsaved changes and field values. |
| Day ruler and navigation | [trip presentation](../../frontend/features/trips/presentation) | Trip-local ordering, current activity status, role checks, deep links and scroll per destination. |
| Expenses and Chat | [frontend guide](../../frontend/README.md) | Server accounting and settlement checks, message history, draft continuity and authenticated realtime. |

The fixture math only illustrates a five-way split with one payer. Never move sample calculations or synthetic permissions into application code. Revalidate each screen with the owner and track production changes through the normal issue workflow.

Be Vietnam Pro 400/500/600 uses the Latin and Vietnamese subsets from Fontsource 5.3.1 ([OFL](fonts/OFL.txt)). The inline icon paths come from lucide-react 0.576.0 ([license](LUCIDE-LICENSE.txt)).
