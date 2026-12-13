# GoPlan Web

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Friends planning and taking a trip together. On small screens, prioritize the organizer during Planning and the whole group's next meeting during Ongoing. This priority follows the trip state. Authorization still depends on active membership and the current role.

## Product Purpose

Turn group decisions into a shared plan that people can act on. A person looking at their phone outside should know where and when to meet. An organizer at a desk should be able to see a gap, assign a stop and check the cost without losing the day they were editing.

## Operating Context

The same trip spans desktop, mobile web and standalone PWA. Preserve the trip identity when moving between sections. Use the trip's local time throughout. In Planning, surface unplanned days, open decisions and the next planning action. In Ongoing, resolve the meeting first and keep past activities accessible. Completed and cancelled states need separate review before redesign.

## Capabilities and Constraints

- Give each trip task a named destination. People should be able to find a poll, checklist or document without knowing which day or activity it belongs to. Give Chat a full workspace.
- Keep personal payments across trips distinct from the group's expenses. Keep trip management and leaving a trip separate from everyday navigation.
- Preserve active membership, captain transfer, private trip access, financial precision and settlement locks. A proposal, collected funds, estimated balance and confirmed payment are different things.
- Respect the browser BFF, ticket-based realtime and existing offline security boundaries. Keep secrets and private trip material out of examples. See [project rules](AGENTS.md) and [trip rules](README.md#roles-and-expenses).
- The [navigation pilot](tools/navigation/README.md) uses synthetic data. Its routes, role switcher and simulated actions do not change production behavior, permissions, live data or the native app.

## Brand Commitments

Keep the GoPlan name and the project's English interface. Keep real place names, Vietnamese diacritics and local currency formatting intact. Use direct verbs and short, specific recovery instructions.

## Evidence on Hand

The [Phase 1 reference](tools/design-system/index.html) preserves the Hội An example for 13 to 15 December 2026, five travelers and a 21:30 meeting at Cầu An Hội at a simulated 20:03 local time. The original audit found inconsistent next stops and unrelated scroll positions leaking across tabs.

The owner chose the day ruler and desktop layout B. The owner rejected both phone layouts that kept all ten destinations on screen. The [Phase 2D pilot](tools/navigation/index.html) now tests a compact menu. The final mobile choice remains open. A completed route shows that a task is reachable. Click counts alone cannot show whether someone understood the result.

## Product Principles

1. Give one reliable answer to the next meeting across entry points.
2. Preserve the person's place and unfinished work when they consult another page. Keep drafts separate by trip and task, and respect who may see or resume them.
3. Make each action predictable. People should know whether a control reveals details, takes them elsewhere or changes something here. Show the result where they acted.
4. Show enough detail to check a shared decision, especially when money changes hands. Keep permissions, privacy and irreversible consequences clear before commitment. Require explicit confirmation for consequential actions.

## Accessibility & Inclusion

Support keyboard, touch, visible focus, text zoom, reduced motion and both bright outdoor and dim evening use. Keep labels available without color or hover. Test from 375 CSS pixels, including longer names, Vietnamese marks, large balances and short viewports.

## Maintaining these decisions

When the owner confirms feedback, update the relevant rule here for product behavior or in [DESIGN.md](DESIGN.md) for interface patterns. Replace superseded guidance and keep the reason. Keep unresolved alternatives and task observations in the [pilot notes](tools/navigation/README.md) until confirmed.
