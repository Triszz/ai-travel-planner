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

