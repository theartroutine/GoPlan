---
name: GoPlan Web
description: GoPlan Web design decisions and interactive references for group travel.
colors:
  paper: "#fcfcfa"
  surface: "#ffffff"
  ink: "#191c1a"
  muted: "#606560"
  line: "#dbded9"
  edge: "#828681"
  soft: "#eff1ed"
  accent: "#b43c1e"
  danger: "#a92538"
  success: "#226548"
typography:
  display:
    fontFamily: "Be Vietnam Pro, system-ui, sans-serif"
    fontSize: "4.5rem"
    fontWeight: 500
    letterSpacing: "-0.04em"
  title:
    fontFamily: "Be Vietnam Pro, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 600
    lineHeight: 1.3
  heading:
    fontFamily: "Be Vietnam Pro, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Be Vietnam Pro, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.55
  caption:
    fontFamily: "Be Vietnam Pro, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
rounded:
  control: "8px"
  dialog: "14px"
spacing:
  step: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "40px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "9px 16px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
---

# GoPlan Web

## Overview

Make the next group decision easy to find. The owner chose the day ruler and desktop layout B, with global commands at the top and trip destinations on the left. The compact mobile menu is a trial. In Planning, help the organizer fill an open day. In Ongoing, show the group the next meeting time, place and host.

The [Phase 2D navigation pilot](tools/navigation/index.html) is the current interaction reference. The [Phase 1 lab](tools/design-system/index.html) preserves earlier experiments and supplies the [reference tokens](tools/design-system/tokens.css). Exact type, dark colors and motion remain under review. Both prototypes use synthetic data. Production web behavior remains unchanged. See [product constraints](PRODUCT.md).

**Key characteristics**

- Trip-local time
- Separate global and trip navigation
- Results where people act

## Colors

Use paper behind the page, surface for controls and dialogs, ink for reading and primary actions, muted for supporting labels, line between rows and edge around fields. Use soft for selected backgrounds. Reserve accent for the time marker, active choices and focus. Pair danger and success with explicit text.

In dim settings use the dark role values in the same stylesheet. Keep the same order and meaning in both themes. Check small labels against their actual background at 4.5:1 or better.

## Typography

Be Vietnam Pro carries English labels and Vietnamese names. Keep tabular numerals on every time and amount.

### Hierarchy

Use display weight 500 for the meeting time. Allow the trip time to scale down to 3.375rem on phones. Keep tracking at or above -0.04em. Use 600 for headings with at least 1.3 line height for tone marks. Body is 0.9375rem, caption 0.8125rem. Test “Thả đèn hoa đăng” and “4.230.000 ₫” without truncation.

## Layout

Use the 4px rhythm for related items and larger gaps between tasks. Let the workspace fill the available area while keeping text readable. The Phase 1 reference limits content width to 1000px. At 580px and below, stack the time above its description.

### Navigation decision

**2026-12-13 · Desktop B approved.** Stacked headers made it hard to distinguish global commands from trip navigation. Keep global commands and the current trip identity in one top bar. Put trip destinations in two groups on the left rail. Give the active task the remaining space without another layer of navigation or repeated headers.

**2026-12-14 · Desktop Timeline.** Keep Schedule, Checklist and Documents visible together under the Timeline heading. The last two are trip-wide tools. People need to reach them even when a long schedule puts the last stop several screens away. The earlier flat pilot predates this grouping.

1. Overview, Timeline (Schedule, Checklist, Documents), Expenses, Chat, Members
2. Polls, Photos, Memories

**Mobile decision reopened.** The owner rejected both versions that displayed all ten destinations at once. Splitting them above and below the content or stacking two rows at the top made it hard to scan a simple trip. Do not reinstate either arrangement as the default.

**Compact trial, pending owner review.** Keep Overview, Timeline, Expenses and Chat immediately reachable. Put a labeled Menu within thumb reach. Open one dismissible sheet with all six other destinations, each named and selectable directly. Keep the current task identifiable after closing it. Preserve drafts, focus and reading position. The menu placement, four direct choices, 11.5rem desktop rail (184px at default text size) and 850px transition at default text size are trial values. Scale the rail and logo column together with text so destination names stay readable.

At 375px, check the time to find Polls, Checklist and Documents without prompting. Compare that effort against reading space, one-handed switching and composer access with the keyboard open. Include device safe areas, text zoom, reduced motion and accidental taps. Reachability alone cannot settle the choice.

## Elevation & Depth

Keep the schedule and ledger flat. Group related controls with alignment and whitespace. Use fine rules only where a dense list needs help tracking rows. Avoid dividers between every section of Overview. Reserve the soft shadow and dim backdrop for temporary layers that need separation.

## Shapes

Use the 8px radius on fields and buttons, 14px for dialogs and 18px on the top corners of bottom sheets. Round markers identify stops. Use consistent Lucide outline icons with text on unfamiliar actions.

## Components

- **Trip Overview.** Use one shared column width for the desktop logo and trip rail so their edges align. Keep trip dates with the desktop trip name. Place management in its own disclosure with explicit confirmation for consequential actions. Let the captain edit About in place. Put its title above the text and give the whole editor one focus treatment. Give pending actions to their named destinations, including Polls and Checklist. Avoid duplicating those destinations in the summary.
- **Day ruler.** Plot stops by trip-local time. Keep the current time labeled. Give dots a 44px touch area and an accessible name. Selecting a past stop must leave a route back to the upcoming meeting. Expand Today by default on ongoing trips. Remember a manual collapse while the same trip is open, including through schedule refreshes and tab switches.
- **Schedule.** Use one editable schedule for All days and individual dates. Give every date filter a visible button edge and fill the selected one. In the day heading, group the name, one edit pencil and Today on the left. Put the read-only date on the right. The pencil edits both fields. Keep offline access in the header.
- **Activity places.** The pin and directions always refer to the destination. If the group meets elsewhere, show Destination first and Meet at separately with a people icon. Show coincident places once. Keep a location note with its place and an activity note with its title. Preserve this distinction on Overview and Timeline.
- **Activity contacts.** Show the contact name and phone number directly on Schedule, separate from the assignee. Keep the entered format visible and offer calling only for a single unambiguous number. Reveal booking references on request. Omit contacts and booking references from offline copies.
- **Activity editor.** Keep type search, selection and authorized creation together in the Type field. Select a new type immediately and preserve the activity draft. Keep the search field still as results change. On touch, let people browse choices before opening the keyboard. Give each field one visible focus treatment, including nested pickers.
- **Checklist.** Keep group progress independent of the current task filter. Align the owner with each task and keep the assignee outside the completion target. Create tasks in the list. Offer to resume an unsent task after a lookup, only within the same authorized trip visit.
- **Documents.** Separate list filters from the activity linked to a new private upload. Distinguish the original, its sharing audience and an encrypted offline copy. Label each action and disclose who gains access before sharing. Keep image download in Preview and let PDFs open in a trusted reader after download.
- **Offline.** Preserve the destination and meeting point distinction in saved schedules. Name the device and retention period, what gets saved and what signing out does. Distinguish removing a local copy from removing the original. Never imply the checklist or an unsaved file will be available offline.
- **Navigation.** Mark the current destination visibly and with `aria-current`. A trailing right chevron opens a named destination. Reserve cross-links for distinct tasks. Label Back with the actual return destination, restore focus and scroll there, and provide a named fallback for direct entry.
- **Disclosure.** Use a leading up or down chevron for optional details of the current task. Keep focus on the trigger, expose `aria-expanded` and preserve the route. Avoid groups of independent expanding tools that move neighboring controls when opened.
- **Actions.** Name the result with a verb. Use a filled button for the main task and a plus for creation. Show the result beside the affected item. Keep a visible keyboard outline and pressed feedback. Disable unavailable actions.
- **Fields.** Keep labels visible. Show limits when they help someone avoid or correct an error, without permanent fine print by default. On error, retain input, focus the field and associate it with a specific correction. Keep permission, privacy, financial and destructive warnings visible before the decision.
- **Drafts.** Preserve edits across a lookup and offer a clear way to resume. Isolate drafts by trip and task. Keep expense proposals separate from recorded expense edits. Respect current access when restoring work.
- **Chat.** Give the conversation and composer the full workspace. Use the shell for identity and navigation. Omit duplicate headers, participant shortcuts and pinned meeting summaries. Keep the conversation accessible by keyboard and the composer reachable as the keyboard opens.
- **Polls.** Make each option a keyboard-operable vote control. Update the proportional bar, vote count, percentage and participation in place. Pair the selected mark with `aria-pressed` and announce participation changes. Keep the counts readable without color or the chart.
- **Dialogs.** Use a dialog for a short edit or confirmation, a popover for context and a sheet for a compact choice. Let Escape dismiss and restore focus. Name the consequence before discarding work.
- **Expenses.** Align amounts on the right. Label each column and distinguish personal shares from estimated balances. Ensure shares sum to the total.
- **Feedback.** Preserve existing content when refresh fails. Provide retry and a clear first action for an empty day.

### Motion

Use 140ms for quick feedback, 200ms for state changes and 300ms for slower comparisons. The CSS ease is cubic-bezier(.2,.8,.2,1). The Motion chapter compares a quartic Standard curve, Spring and Linear. Treat those comparisons as experiments. With reduced motion, resolve immediately and keep the destination readable.

## Do's and Don'ts

### Do

- **Do** keep the 21:30 meeting at Cầu An Hội consistent across Overview, Timeline and Chat in the sample.
- **Do** expose earlier stops on demand and keep navigation labels visible.

### Don't

- **Don't** repeat the same meeting in a cover, shortcut grid and schedule.
- **Don't** bury trip tools behind unlabeled icons or nested menus. Keep Chat in the main workspace.
- **Don't** repeat navigation as shortcut lists or add tiny instructions to explain ambiguous controls.
- **Don't** copy prototype accounting or synthetic role assumptions into production.
