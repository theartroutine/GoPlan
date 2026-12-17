# Offline GoPlanAI scenarios

Run from `backend/` with the normal Python dependencies and disposable PostgreSQL
test settings from the Django CI job. Leave the provider key unset. No worker,
browser, network provider or paid evaluator is needed.

```sh
python manage.py test ai.tests.scenarios --settings=configs.ci_settings --noinput -v 2
```

Django also discovers these tests in the regular CI suite. Each verbose result
names its category and case. Score one pass per method only when all its checks
hold. Any error or failure makes the command fail. Count controls separately
from product scenarios. The availability line is diagnostic and has no points.

## Reference run

Before adding tests, main `ef2db2fd683b82584ecf69ceaab73c944140e8c6` passed
300 AI tests. A direct context probe on that revision included 120 of 121
activities and 80 of 81 expenses. Day 2 and its ISO date resolved to the
second section in local intent repair. An unspecified day had no target.
Replaying the new cases against the same application code gave these results.

| Category | Passed | Required observations |
| --- | ---: | --- |
| Itinerary | 3/3 | Trip-local midnight in Japan, day and time repair, an ISO date with no section, no invented target |
| Context | 3/3 | Advice with duplicate titles, actor-visible chat, bounded rows, full total and matching version snapshots |
| Money | 3/3 | No equal-split fallback, exact selected shares on confirmation, no underfunded settlement |
| Approval | 4/4 | Active membership, current captain after transfer, one execution, terminal trips, stale version |
| FollowUp | 2/2 | Fill the same draft, cancellation stays final, invalid second tool rolls back the first |
| Controls | 2/2 | Reject a valid action scored as advice and a fabricated one-unit change to the total |

The baseline reported `day_2_visible=False oldest_bill_visible=False`. Day 1
consumed the activity budget before the requested day's only visit. Bills
from 1,000 through 1,080 VND totaled 84,240 VND even though the oldest detail
was absent. Compare these flags across revisions. Neither omission is a
required outcome. The row budgets, authoritative total and version scope
remain assertions.

## Extending the suite

Use `ScenarioCase` with the synthetic June trip. Reuse `busy_timeline` or
`expense_history` for boundary cases. In `replay`, omit `calls` to exercise
local repair of a text-only completion, or supply scripted name/argument
pairs for tool validation and execution. Specify the allowed dispatch sequence
independently in `expected_tools`. Assert facts on the serialized context and
persisted drafts before calling `confirm` with an explicit actor.

The runner uses real database rows, tool schemas and handlers. The write
observer checks Django ORM inserts, updates and deletes during the turn.
Advice permits only interaction bookkeeping. Action turns may also write
drafts. Each test rolls back its synthetic data.

The completion boundary follows the fixture pattern in `e2e/worker.py`.
These checks measure context and backend decisions with scripted inputs.
They cannot score a model's interpretation, wording, factual accuracy in free
text or choice of tool. They also do not exercise HTTP, queue delivery or UI.
Keep inputs synthetic and report only case results and aggregate diagnostics.

## Provider context policy

`ProviderPrivacy` runs the SDK serializer against an in-memory HTTP mock. Its
synthetic markers check the entire request body, including the two system
messages. Tool schemas still name optional private inputs so a traveler can
explicitly supply them. Never log request bodies, tool arguments or responses.

[The provider projection](../../agent/provider_context.py) selects fields at
each level. Adding a field to a UI response does not opt it into completions.
The same bounded core supports questions and combined actions in a single turn.

| Sent automatically | Purpose |
| --- | --- |
| Trip name, destination, dates, currency, timezone, local time and status | Ground trip questions, dates, amounts and lifecycle |
| Actor ID and active member IDs, display names and roles | Resolve “me”, assignments, collectors and contributions |
| Section dates and IDs, activity IDs, titles, times, type, assignment, capabilities, status and custom type choices | Select days and draft changes against visible items |
| Expense IDs, titles, split mode, amounts, collector, status, locks and permissions | Target bills and preserve split and funding semantics |
| Trip totals, balances by member, settlement and transfer IDs, parties, amounts and payment states | Answer from exact trip totals and identify settlement actions |
| Unexpired, visible drafts needing input that the actor may edit, with ID, action, status and known missing fields | Fill an existing draft using server-defined field labels. Clarify ambiguous matches |
| Counts, incomplete days and history availability | Distinguish omitted details from empty results |

Keep version snapshots, profile tags, trip/message IDs, locations, meeting
points, contacts, bookings, notes, URLs, QR/file fields, descriptions and
draft content (including summaries) out of automatic context. The local
itinerary planner still checks booking and other constraints without a
completion. Authorization, target validation and confirmation stay on the
server. The authorized Timeline response retains the original fields.

Each completion includes the current visible prompt once in the user role.
Recognized recaps can include chat immediately. Other ordinary requests start
with unread coverage and no history. The model can call read_recent_chat once
with no arguments for any clause requiring discussion. A second completion
receives the tool result alongside the trip facts, without pending drafts or
preliminary assistant prose. The SDK returns any required thinking field to
the provider within this turn only. Never persist it or include it in logs.

The server checks the active member, prompt visibility and worker claim again
before sending the result. It reads up to 20 ordinary group messages and
sender names strictly before the question, even for a delayed worker. Hidden
messages, earlier AI prompts and AI replies are excluded. Deleted and withheld
messages have empty placeholders within the window. An empty result is distinct
from an unread window. A model may still miss a request, ask for unnecessary
history or misstate coverage. Offline fixtures select the tool explicitly.

Short replies can refer to the immediately preceding successful, visible
advice exchange in the trip for up to ten minutes. Both messages must still
be visible to the same requester. Intervening speakers, failed turns and
drafts break continuity. The server recognizes schedule and expense recaps
and requests for detail. It passes a topic, request kind and optional trip
date, never the previous prompt or answer. An ambiguous yes asks which
recap to show. A named choice or an explicit request for both can then
continue. This is not general-purpose conversational memory.

A direct request for more detail after a discussion read can reuse the original
cutoff once, checked again for visibility. A nullable flag on the interaction
records a direct read. Older turns use the existing recap recognizer. A bare
yes or an assistant suggestion cannot grant chat access. Continuations and
turns supplied with history are read-only. Only the reply tool is offered,
and batches containing other tools are rejected before dispatch.
Ask for actions separately and confirm drafts in the existing UI.

This is field minimization. Checks for obvious links, phone-like numbers,
mentions and some contact or booking language can miss sensitive text or
withhold harmless text. Travelers can still put private details into the
explicit prompt, names, titles, destination or ordinary chat. Opaque IDs
are linkable across turns. Offline tests do not measure model behavior.
