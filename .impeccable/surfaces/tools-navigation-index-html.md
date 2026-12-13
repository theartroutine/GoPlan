---
version: 1
slug: "tools-navigation-index-html"
primary_target: "tools/navigation/index.html"
related_targets: ["tools/navigation/shell.js","tools/navigation/trip.js","tools/navigation/pages.js"]
---

# GoPlan Web Phase 2D navigation pilot

Mode: Operate. Test whether travelers can find a trip task and return to their work. Use synthetic data only. The role switcher simulates a view and grants no access.

## Direction contract

**THESIS** Keep global commands, trip identity and trip destinations distinct. Follow the [desktop B decision](../../DESIGN.md#navigation-decision). The owner rejected both crowded phone layouts. The new compact menu is an experiment.

**OWN-WORLD** Use the [reference tokens](../../tools/design-system/tokens.css), trip-local day ruler and aligned times and amounts.

**STORY** Start a Chat draft, consult Timeline and return to the draft. Check that switching trips keeps unfinished work separate. Try voting and read the result in place.

**FIRST VIEWPORT** Show the current trip, active destination and usable content. Leave the full workspace to Chat when selected.

**FORM** Test four direct phone destinations and a labeled Menu for the other six. No second menu level. Keep comparison controls outside the trip workspace.

**FINISH** Follow the [task guide](../../tools/navigation/README.md). Record hesitation, unexpected actions and lost context alongside completion. Keep observations separate from owner decisions.
