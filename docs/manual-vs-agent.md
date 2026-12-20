# Agent vs Manual mode on 10 requests

The write-up for PA#5 criterion 4: the agent should reach a saved schedule with
no violations in **at most half the time** a person takes in manual mode.

**Status: the experiment has not been run yet.** This document defines how it
will be measured, so that the numbers cannot be produced by a stopwatch or by a
person's recollection later. The tables below are empty on purpose: no request
has been measured, and no result is claimed.

## 1. What is measured

`request-open-to-save = plan.saved.timestamp - request.opened.timestamp`

Both timestamps come from the API's own clock, in the telemetry stream:

| Event            | Written by                                         | When |
| ---------------- | -------------------------------------------------- | ---- |
| `request.opened` | `POST /api/v1/request-lifecycle/opened`             | When the mode's planning page is opened. |
| `plan.saved`     | `PlansController.savePlan`, `201 Created` only      | After the publication is committed. |

The start boundary is the **page open** in both modes (`/plan` for agent,
`/plan/manual` for manual), not the form submission, so the interval includes
the agent's generation time and the person's assembly time alike. The full
contract, including why the two boundaries are equivalent and what is excluded,
is `docs/telemetry.md` section 12.

Nothing is timed by hand. A number in this document must be traceable to the two
event lines quoted beside it.

## 2. The ten requests

Take them from the PA#4 dev set, or write them; state which. Each row records
the request's inputs, because a request is only comparable between modes if
both modes were asked for the same trip.

| # | Id | Date | Hours | Starting point | Budget | Group | Source (dev set / written) |
| - | -- | ---- | ----- | -------------- | ------ | ----- | -------------------------- |
| 1 | | | | | | | |

## 3. Per-request results

Rules for filling this in:

- Both modes for every request, on the deployment.
- The person who did the manual run is **named**, and each row says whether
  they had seen the request before.
- Which mode went first **alternates** by request, so the second run is not
  always the informed one.
- One Save per request per mode; a retried Save replays and does not add a
  second completion.

| # | Mode first | Agent time (ms) | Manual time (ms) | Agent ÷ Manual | Violations blocked on the way (agent) | Violations blocked (manual) | Edits made to the agent's schedule before Save |
| - | ---------- | --------------- | ---------------- | -------------- | ------------------------------------- | --------------------------- | --------------------------------------------- |
| 1 | | | | | | | |

"Violations blocked on the way" is the validator's own answer at Save
(`422` rejections and the `validator.rejected` spans), not a guess: an edit that
was never sent has no violation.

## 4. The result

| Statistic | Value |
| --------- | ----- |
| Median agent time | |
| Median manual time | |
| Median agent ÷ median manual | |
| Meets "at most half"? | |

The ratio is median over median, computed by `measureRequestLifecycle` from the
raw events. A miss is reported as a miss.

## 5. Where the agent lost

At least one request where the agent was slower or needed more edits, with the
reason read from its events (repair rounds, tool calls, a limit stop):

| # | What happened | Evidence (event lines) |
| - | ------------- | ---------------------- |
| | | |

## 6. Reproducing one request

For each request and mode:

1. Open the mode's page; the API records `request.opened`.
2. Do the work in that mode; edit the schedule as needed.
3. Press Save until the backend confirms it.
4. Collect both lines by `requestId`, quote them, and compute the difference.

A request that was never saved has no `plan.saved` and is excluded from the
completion times, never counted as a fast run.

## 7. Preconditions verified before the experiment (Phase 3.2)

Checked by running the application; see `docs/telemetry.md` section 13.

- One open per page navigation, in both modes, direct and client-side. A
  refresh starts a new request, so **record every reload** and avoid them.
- The mode is set by the page that opened the request, and an edit cannot
  change it. Since Phase 3.3 the API also *enforces* this: a plan's mode comes
  from the recorded request, so a request opened as manual cannot be stored as
  agent even by a hand-made API call (`docs/telemetry.md` section 14).
- `plan.saved` is written only for a successful, first-time Save: a retry or a
  rejected Save cannot shorten a request.
- The lifecycle migration was applied and read back on a disposable
  PostgreSQL, and the metadata survives an edit and a new process.

**Not verified:** the full Manual and Agent flows were not driven to a Save in
a browser during this phase (the browser session ran against a stub API with no
place data, so no stops could be added). The per-page open behaviour *was*
observed in a real browser. Before the ten requests are run, do one full Save
in each mode on the deployment and check that exactly one `plan.saved` appears.

## 8. Full browser Save verification (Phase 3.4)

Both modes were driven to a successful Save in a real browser, against the real
Next.js web app (port 3000), the real NestJS API (port 3001) and a disposable
PostgreSQL (`atp-pg34`, port 55435). Nothing was mocked and no recorder was
stubbed.

| Mode  | Plan id                                | Request id                             | Publication id                         |
| ----- | -------------------------------------- | -------------------------------------- | -------------------------------------- |
| Agent | `fda8d333-4ec9-472b-9251-d26905d6494c` | `38aba408-8079-4e5c-ae44-0dffb9fd5357` | `f5962361-6f93-47a4-8b20-6dd4d2023213` |
| Manual | `dac52fd0-223e-4553-be00-fcebb39e972c` | `12b4dc8d-59d1-4a63-8f36-32c9650df085` | `2185a051-1f93-4bb5-9159-c809424bcfe3` |

What each flow did, through the UI only:

- **Agent** (`/plan`): prompt submitted, the real Gemini model ran the tool
  loop, 2 stops were suggested (Bảo tàng Mỹ thuật, Cộng Cà Phê), both kept on
  the candidate step, reviewed, then saved. The page then showed
  `Đã lưu và chia sẻ lịch trình cho nhóm.` with the share id above.
- **Manual** (`/plan/manual`): group chosen, date set, two stops added by hand
  with times, reviewed, saved. Same success state.

The telemetry read back from the database for those two requests:

| Event            | Timestamp                | Request id                             | Mode   |
| ---------------- | ------------------------ | -------------------------------------- | ------ |
| `request.opened` | 2026-12-20T12:12:05.716Z  | `12b4dc8d-59d1-4a63-8f36-32c9650df085`  | manual |
| `plan.saved`     | 2026-12-20T12:14:16.993Z  | `12b4dc8d-59d1-4a63-8f36-32c9650df085`  | manual |
| `request.opened` | 2026-12-20T12:15:04.034Z  | `38aba408-8079-4e5c-ae44-0dffb9fd5357`  | agent  |
| `plan.saved`     | 2026-12-20T12:18:23.408Z  | `38aba408-8079-4e5c-ae44-0dffb9fd5357`  | agent  |

Exactly one open and one save per request, the request id matches the one
persisted on the plan, and the stored mode matches both the route the request
was opened from and the `PlanningRequest` row. The interval is
`plan.saved - request.opened`: 131 s manual, 199 s agent.

Replaying the manual Save with the same `Idempotency-Key` answered `200 OK` and
created no second publication and no second `plan.saved`, so a retry cannot
shorten a request.

These are two single requests, not the ten-request experiment. **Criterion 4 is
still not complete**, and the tables above are not a result for it.

