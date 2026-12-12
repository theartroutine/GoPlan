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
