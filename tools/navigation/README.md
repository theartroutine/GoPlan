# GoPlan Web navigation review

This is a local decision aid with synthetic data. The [desktop decision](../../DESIGN.md#navigation-decision) now groups Schedule, Checklist and Documents under Timeline in the app. This earlier pilot retains its flat layout for comparison. The mobile layout is open. The pilot uses the [component lab](../design-system/README.md) tokens, icons and motion. It leaves the production app unchanged.

## Try it

Run from the repository root on macOS or Linux. The temporary directory limits the server to the two reference sites. No account, backend, package install or production data is required.

```sh
site=$(mktemp -d)
ln -s "$PWD/tools/navigation" "$site/navigation"
ln -s "$PWD/tools/design-system" "$site/design-system"
python3 -m http.server 41871 --bind 127.0.0.1 --directory "$site"
```

Open [the navigation prototype](http://127.0.0.1:41871/navigation/). Stop the server with Ctrl+C. To rerun the automated routes, use `node tools/verify-navigation.cjs` with the existing frontend Playwright dependency and Chrome.

## Desktop Overview under review

The owner is comparing a new arrangement in the [authenticated app](../../frontend/features/trips/presentation/overview-tab.tsx) under [#223](https://github.com/theartroutine/GoPlan/issues/223). The desktop trial groups Budget and Members side by side with one vertical separator, then About in the same quiet surface. The segmented budget dial shows the proportion spent. The day ruler and Today remain on the page background below. Status sits near Manage trip. Keep the compact phone layout oriented to the next stop or planning gap. Neither the exact desktop order nor the status position is a final design decision. The prototype below records the earlier trial.

## 2A. Architecture decisions

| Area | Evidence in the current web app | Prototype decision |
| --- | --- | --- |
| Personal space | [Sidebar](../../frontend/features/shell/presentation/sidebar.tsx) contains Dashboard, My payments, Friends, Profile and Settings. The [top bar](../../frontend/features/shell/presentation/top-navbar.tsx) reserves the home shortcut for installed mode. | Keep My trips available on every trip. Separate personal payments across trips from group expenses. Keep the trip name and switcher visible. Group account destinations separately. |
| Trip workspace | [Trip tabs](../../frontend/features/trips/presentation/trip-tab-bar.tsx) put Member before Timeline and include Leave Trip in the navigation. | Keep ten named destinations. On a phone, use four persistent links and one clearly labeled Menu. Put leaving and management inside trip settings. |
| Planning and Ongoing | [Overview](../../frontend/features/trips/presentation/overview-tab.tsx) owns polls and documents. [Timeline](../../frontend/features/trips/presentation/timeline-tab.tsx) owns the checklist, documents and offline entry. | At planning time prioritize open dates, invitations and group decisions. On the road prioritize the next time, meeting place and host. Keep trip-wide polls accessible outside stops. Use one destination for a tool reached from multiple places. |
| Money | [Trip rules](../../README.md#roles-and-expenses) distinguish contributions, proposals, settlement and transfers. | A member proposes an expense. A captain records it. A proposal leaves spending unchanged. Review settlement separately from outstanding invitations and tasks. |
| Return paths | The [shell](../../frontend/features/shell/presentation/app-shell.tsx) uses one main scroll area. [Timeline jumps](../../frontend/features/trips/presentation/use-timeline-navigation.ts) scroll to targets. | Give each trip and destination its own remembered position. Preserve drafts when consulting another page. Keep the caller when following an explicit link. |

## 2B. Desktop decision and phone trial

The [desktop preview](http://127.0.0.1:41871/navigation/#/hoi-an/overview) opens in B with a left rail. A remains available for desktop comparison. Both old phone designs were rejected because ten persistent choices crowded the screen.

Open the [compact phone trial](http://127.0.0.1:41871/navigation/?phone=compact#/hoi-an/overview) or [Chat at 375 px](http://127.0.0.1:41871/navigation/?phone=compact#/hoi-an/chat). Older phone links open this trial too. It is a candidate for review, not a production commitment.

- Overview, Timeline, Expenses and Chat are one tap away.
- Menu opens a single sheet with Polls, Checklist, Documents, Members, Photos and Memories. Press Back or Escape to dismiss without leaving the current task.
- On a phone, find your packing list, consult the booking and change your vote. Type a message, switch to Timeline and return to the draft. Notice any mistaken taps or hesitation about where to look. A desktop simulation does not exercise a physical keyboard or device insets.

## 2C. Rules for interactions

The previous pilot hid three tools among date summaries. A participant reached eight actions on the first task with only one of two milestones recorded. Treat this as evidence to revisit discoverability. The count alone cannot explain the person's intent.

| Cue | Expected result |
| --- | --- |
| Named tab with active state | Change workspace. The current trip stays visible. |
| Leading down or up chevron | Reveal or fold content here, preserving the route and focus. |
| Trailing right chevron | Open a named destination. Reserve these links for a distinct task. |
| Left arrow with a destination | Return to an identified caller. |
| Plus and verb | Start an edit. Close an inline editor without losing a draft. |
| Choice mark and proportion | Vote directly. Update counts, percentages and participation on the same page. |

Use the available height for Chat. Keep navigation in the shell and remove the repeated heading, participant shortcut and pinned meeting. Keep messages readable on wide screens. Use detailed labels for dates and amounts, show corrections on invalid input, and retain warnings for financial or irreversible actions.

- Switch trips deliberately. Keep edits, chat and financial totals separate. The role picker changes the perspective in a demo. Production must check active membership and role on the server.
- Use a page for a sustained task or a route that needs its own Back behavior. Expand previous stops inline. Use a popover for short destination choices and confirmation for a consequential action. Use the [dialog reference](http://127.0.0.1:41871/design-system/#dialogs) for keyboard and cancellation rules.
- Keep form errors beside the field and retain other inputs. Preserve the current reading position on return. A deep link should reveal its own destination. Keep focus visible after going back. Chat drafts stay in the tab and must survive an itinerary lookup.
- Show finalization and transfer confirmation as separate concepts. Unfinished packing or other activities alone do not prevent completion. No simulation sends invitations or funds, closes a trip or grants real access.

## 2D. Review one task at a time

Open **Task guide** from the prototype controls. On a phone, open Menu inside a trip or Account outside it to find the controls. Start with 1 and 5, then try 2, 3, 4 and 6. Desktop A and B can still be compared at the same width. Complete one run before switching layout. Starting a task resets its sample trip. The guide keeps the latest result per task, layout and width. Reopening the guide during a task shows the remaining steps. Choose Continue to keep the current draft. Reloading clears local results.

| Task | Observe first | Completion evidence |
| --- | --- | --- |
| 1. Join the group | Does the person know where to look after choosing Hội An? | Visit Timeline or inspect activities on Overview, then open Checklist. |
| 2. Meet tonight | Can they say 21:30, Cầu An Hội and the host without opening a second page? | Choose Chat in the same trip. The observer checks comprehension independently. |
| 3. Plan a free day | Can the organizer find what is still missing in Đà Lạt? | Add a stop for 20 Dec, simulate an invitation and create a poll. |
| 4. Share a cost | Is the split understandable before saving? | Record an expense inline as captain and verify the total. |
| 5. Keep your place | Does checking the meeting interrupt writing? | Type a draft, consult Timeline, return to Chat and find the same draft. |
| 6. Prepare to finish | Can the captain tell blockers from optional work? | Expand both parts of the same review page. |

The count is a local comparison of control clicks and form submissions. A passing path proves reachability only. Separately note first hesitation, mistaken destination, backtracking, lost context and whether the result was understood. Equal counts cannot identify a winner. No session data is transmitted.

## Decision gate and scope

The desktop choice does not determine mobile. Record the task, observed friction and impact before changing a component. Address blockers in this phase, then retest the same route. Keep other suggestions tied to their planned phase.

- **Before 2E:** confirm the compact layout, check real keyboard and safe area behavior, and verify the two roles on the selected paths. Keep [pending action indicators](../../frontend/features/trips/presentation/trip-attention.tsx) and approved deep links when migrating.
- **During 2E:** map prototypes to authenticated routes and restore page state safely. Preserve existing API, offline storage and permissions. Use the existing issue and PR workflow.
- **Later:** production scheduling and time edge cases belong to Phase 3. Payment operations and reporting belong to Phase 4. Live messages, media, detailed membership workflows and global pages stay in Phases 5 and 6. Offline encryption and reconnect handling remain production concerns, outside this local experiment.
