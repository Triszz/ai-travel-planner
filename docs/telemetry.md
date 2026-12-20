# Telemetry: the event stream of a planning run

Phase 2.1 (instrumentation foundation). It describes **what exists in the code
today**. Metrics aggregation, the dashboard, the SLO and the alert are Phase 2.2
and do not exist yet.

## 1. The two streams

| Stream    | File (default)               | Shape                       | Purpose                     |
| --------- | ---------------------------- | --------------------------- | --------------------------- |
| Run log   | `logs/agent-runs.jsonl`      | one line per **run**        | The PA#3 run log, unchanged |
| Telemetry | `logs/agent-telemetry.jsonl` | one line per **event/span** | PA#5 criterion 3            |

The run log is untouched by this phase: its builder, its fields and its sink
are the same, so every existing consumer keeps working. Telemetry is a second,
additive stream, configured independently (`AGENT_TELEMETRY_PATH`, default
`apps/api/logs/agent-telemetry.jsonl`; `AGENT_RUN_LOG_STDOUT=1` also mirrors it
to stdout).

Both paths are under `apps/api/logs/`, which is git-ignored.

## 2. Event schema

One JSON object per line:

```json
{
  "timestamp": "2026-12-19T16:20:31.412Z",
  "level": "warn",
  "service": "api",
  "eventName": "validator.rejected",
  "mode": "agent",
  "runId": "6f1c...",
  "requestId": "6f1c...",
  "status": "rejected",
  "durationMs": 3,
  "attributes": { "ruleCodes": "CLOSED,OVER_CAP", "violationCount": 2 }
}
```

- `timestamp`: ISO 8601, **UTC**, milliseconds, always `Z` (from a wall clock).
- `level`: `debug` | `info` | `warn` | `error`.
- `service`: `api`.
- `eventName`: from the closed catalog below.
- `mode`: `agent` or `manual`. Every run span is `agent` by construction; the
  lifecycle events (`request.opened`, `plan.saved`) carry the mode of the
  request, which their caller must state (section 12.4).
- `runId`, `requestId`, `planId`, `errorCode`, `durationMs`, `status`:
  **omitted when they do not apply**, never written as `null`.
- `durationMs`: whole milliseconds from a **monotonic** clock, never negative.
- `attributes`: allowlisted, primitive-only diagnostics.

`status` and `level` are properties of the event name, not choices of the
caller, so a span cannot be logged as a success by mistake.

## 3. Event catalog and span hierarchy

One run is one tree, correlated by `runId` (the run's existing id;
`requestId` is the same value today).

```
run.started
├── model.call.started → model.call.succeeded | model.call.failed | model.call.timed_out
├── tool.call.started  → tool.call.succeeded | tool.call.failed  | tool.call.timed_out
├── repair.round.started              (once per round, max 2)
│     └── repair.exhausted             (when the budget is used up)
├── validator.started → validator.passed | validator.rejected
└── run.completed | run.incomplete | run.failed | run.timed_out | run.stopped_by_limit
```

The terminal event is emitted from the single exit path of `AgentLoop.run`, so
there is **exactly one per run**; `run.stopped_by_limit` carries the limit
(`TOOL_CALLS`, `REPAIR_ROUNDS`, `TIMEOUT`).

Known gap: a `terminal` event is emitted when the run ends, and a tool or model
call that is abandoned at the deadline may still settle afterwards in the
provider. Its span is recorded as `timed_out`, which is what the run observed.

## 4. Correlation

- `runId` is created once, in `PlanningRunService.run` (`randomUUID()`), and
  passed to the loop as `runLogIdentity`. Every span is emitted through one
  helper that attaches it, so no span invents its own id.
- `planId` is available to the schema but is **not** emitted yet: a planning
  run is stateless and has no plan id until the user accepts the draft. It will
  matter for the Save/publication events of Phase 2.2.

## 5. Redaction boundary

`apps/api/src/observability/redaction.ts` is the only way an attribute reaches
the stream.

- **Allowlist, not blocklist**: each event declares the fields it may carry and
  their kind (`identifier`, `integer`, `boolean`, `enum`, `codes`). Anything
  else is dropped, whatever its name.
- Only **primitives** survive: an object, an array or an error is never an
  attribute value, so nothing is serialised wholesale.
- An **identifier** must match a conservative pattern and must not contain a
  credential shape (Google key, bearer token, JWT, email address, credential
  words). This is defence in depth behind the allowlist.
- **Errors** are reduced to a name and a code. The message and stack are never
  read.
- `ruleCodes` must be known rule codes: a violation message is never echoed,
  only its code and a count.

What is **never** recorded: API keys, access/refresh tokens, passwords,
authorization headers, member names, email addresses, raw prompts, full model
responses, schedules and tool inputs/outputs.

The user id stays in the **run log** only (it was there before this phase, as
`userId`, and is needed to attribute a run). The telemetry stream does not
carry it: `runId` is enough to join the two streams.

## 6. Sink behaviour

- **Synchronous** append (`createFileTelemetrySink`). The volume is tiny (a few
  dozen bounded lines per run), so a synchronous write costs microseconds and
  avoids an unbounded buffer, an ordering problem against the terminal event,
  and unhandled rejections.
- **Never throws**: a write failure is contained. A failed telemetry write
  cannot make a plan succeed or fail, and the planning outcome is decided
  before anything is recorded.
- No retry, no queue, no new infrastructure dependency.

## 7. Inspecting one run's events

On a machine with the log files:

```bash
# every event of one run, in order
grep '"runId":"<RUN_ID>"' apps/api/logs/agent-telemetry.jsonl

# the same run in the run log (one line)
grep '"runId":"<RUN_ID>"' apps/api/logs/agent-runs.jsonl
```

With `AGENT_RUN_LOG_STDOUT=1`, the same lines appear in the service output.

## 8. Backward compatibility

| Consumer                          | Effect                                   |
| --------------------------------- | ---------------------------------------- |
| `run-log.ts` / `run-log.sink.ts`  | **Unchanged**                            |
| `run-log.spec.ts` (RL-01 … RL-06) | Passes unchanged                         |
| `travel-eval` tool log            | Not touched: a different file and format |
| CLI / eval reports                | Not touched                              |

Additive changes only:

- `ModelResponse` gained an optional `usage` (a provider that reports nothing
  leaves it absent).
- `ToolRegistry.dispatch` gained an optional `observe` parameter; its return
  value is unchanged.
- `AgentLoopOptions` gained an optional `telemetry`.

No field was renamed or removed.

## 9. Metrics aggregation (Phase 2.2)

`apps/api/src/observability/metrics.ts` is a **pure** function over parsed
events: no database, no network, no file system, no model, no mutation of the
input, deterministic output.

```ts
aggregateMetrics(events: readonly MetricEvent[]): MetricsSnapshot
parseTelemetryJsonl(content: string): ParsedTelemetry   // metrics-reader.ts
percentile(values: readonly number[], q: number): number | null
```

`metrics-reader.ts` is the ingestion boundary (JSONL text -> events + parse
errors); it is separate from the aggregation. A malformed line is reported by
**line number and a short reason** and never echoes the payload.

### 9.1 Metric definitions and source events

| Metric                   | Source event(s)                                 | Definition                                                                                        |
| ------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Plans per hour           | `run.started`                                   | One bucket per UTC hour (`YYYY-MM-DDTHH`) of the run's start timestamp; each run counted once     |
| Plan duration p50/p90    | terminal events with `durationMs`               | Nearest-rank percentile over runs with exactly one distinct terminal event and one valid duration |
| Successful plan duration | `run.completed`                                 | The same, restricted to runs that completed                                                       |
| Tool structure rate      | `tool.call.succeeded` / `failed` / `timed_out`  | `valid / total`, where valid = `argumentStructure == valid` **and** `outputStructure == valid`    |
| Repair rounds            | `repair.round.started`, `repair.exhausted`      | Distinct `(runId, repairRound)` pairs                                                             |
| Validator violations     | `validator.rejected`, `validator.passed`        | Rejected executions, distinct rejected runs, summed `violationCount`, distinct codes per run      |
| Limit stops              | `run.stopped_by_limit`, `run.timed_out`         | Counted by `attributes.limit`, with `TIMEOUT` for `run.timed_out`                                 |
| Model calls              | `model.call.succeeded` / `failed` / `timed_out` | Totals by outcome; token sums only from reported values                                           |
| Model spend              | `model.call.succeeded`                          | **Unavailable** (see 9.4)                                                                         |

### 9.2 Numerators and denominators

- **Tool structure rate**: numerator = completion events where both verdicts
  are `valid`; denominator = all tool-call completion events. A missing
  verdict is `unknown` and is **never** counted as valid. A `tool.call.started`
  with no completion is reported separately as `startedWithoutCompletion`: the
  events carry no span id, so it cannot be paired, and it is not added to the
  denominator.
- **Repair average**: numerator = distinct repair rounds; denominator = runs
  with exactly one terminal event (`eligibleRuns`). It is `null` when no run is
  eligible, never `0`.
- **Run counts**: only runs with a `run.started` event are runs. A span is
  never a plan.

### 9.3 Eligibility, percentiles, duplicates, missing data

- **Duration eligibility**: exactly one distinct terminal event with exactly
  one valid, non-negative integer `durationMs`. Otherwise the run is excluded
  from the percentile sample and the ambiguity is reported.
- **Percentile method**: nearest rank, `p(q) = the ceil(q*n)`-th smallest
  value (1-based). No interpolation, so every reported percentile is an
  observed duration. An empty sample is `null`, never `0`.
- **Duplicate policy**: a repeated `run.started` for one run counts once
  (`DUPLICATE_RUN_START`); a repeated terminal event is reported
  (`DUPLICATE_TERMINAL_EVENT`); a repair round is keyed by `(run, round)`; a
  rule code is counted once per run, so a re-serialised rejection cannot
  double it. Model/tool calls are **not** de-duplicated: several calls per run
  are legitimate.
- **Missing data**: nothing is imputed. An absent value leaves the metric
  `null` (or the count at 0 with the gap reported), never `0` as if measured.
- **Timestamps**: only `YYYY-MM-DDTHH:MM:SS.sssZ` (UTC) is accepted. A local
  offset is `INVALID_TIMESTAMP` and the event is not bucketed.

### 9.4 Data-quality warnings

`dataQuality.issues` lists sorted `{ code, count }` for: `MALFORMED_EVENT`,
`UNKNOWN_EVENT_NAME`, `MISSING_TIMESTAMP`, `INVALID_TIMESTAMP`,
`MISSING_RUN_ID`, `ORPHAN_RUN_EVENT`, `DUPLICATE_RUN_START`,
`DUPLICATE_TERMINAL_EVENT`, `MULTIPLE_TERMINAL_EVENTS`, `MISSING_TERMINAL_EVENT`,
`INVALID_DURATION`. `dataQuality.complete` is false when any is present.
Contradictory lifecycle events are reported, never silently repaired.

### 9.5 Explicitly unavailable

- **Model spend versus cap**: no reviewed provider pricing table and no
  configured spend cap exist in this repository, so no cost can be calculated.
  The snapshot returns `available: false` with a reason and reports token
  counts instead. The smallest fix is a reviewed, versioned price table plus a
  configured cap, in a later phase.

### 9.6 Running the metrics tests

```bash
npm test --workspace=api -- src/observability
```

(or `npx vitest run src/observability` in `apps/api`). The suites are
`metrics.spec.ts`, `metrics-reader.spec.ts`, `event.spec.ts` and
`redaction.spec.ts`.

### 9.7 How a dashboard would consume it

A future dashboard would read the JSONL file with `parseTelemetryJsonl`, call
`aggregateMetrics(events)` for a chosen time window, and render the fields of
`MetricsSnapshot` (buckets as a bar chart, the two duration summaries as
tiles, the rate as a gauge, the counters as tables) plus the data-quality
panel. **No dashboard, SLO or alert exists today.**

## 10. Operator dashboard, SLO and alert (Phase 2.3)

### 10.1 Data flow

```
Agent run -> TelemetryRecorder -> JSONL file (AGENT_TELEMETRY_PATH)
          -> TelemetryStore (bounded read) -> aggregateMetrics / evaluateSlo
          -> GET /api/v1/observability/*  -> Next.js pages under /observability
```

The API reads the file; the web app only speaks HTTP to the API, because the two
containers do not share a filesystem.

### 10.2 Storage and retention

Where the data lives is decided by one rule (`apps/api/src/observability/config.ts`):

| Setting | Backend | Used by |
| --------------------- | ------------------------- | ------------------------------- |
| `NODE_ENV=production`, nothing else | PostgreSQL, **required** | The deployment |
| `OBSERVABILITY_STORAGE=postgresql` | PostgreSQL, **required** | Forces it explicitly |
| `OBSERVABILITY_STORAGE=file` | JSONL files | A checkout (refused in production) |
| Nothing set, not production, no database | JSONL files | A checkout, the test suite |

The rule **fails closed**. In production an unset value means PostgreSQL, and a
missing or malformed `DATABASE_URL` is a startup error rather than a fallback to
JSONL: a silent fallback would keep the process healthy-looking while its
evidence was lost on the next restart. An unknown `OBSERVABILITY_STORAGE` value
is always an error. The error names the variable, never its value.

- **The deployment (Render + Supabase) is the PostgreSQL backend.** Render's
  free web services have an ephemeral filesystem, and the service spins down
  after 15 minutes idle, so a JSONL file there is not durable evidence. The
  database is already part of the deployment and survives restarts, redeploys
  and spin-downs.
- Telemetry is one row per event in `TelemetryEvent`: `payload` is the exact
  event object a JSONL line would hold, so the reader parses it with the same
  `parseTelemetryJsonl`. The file format is unchanged where files are used.
- Alert history is `AlertHistory`, with `dedupeKey` unique: the same transition
  cannot be recorded twice.
- `AGENT_TELEMETRY_PATH` and `AGENT_ALERT_HISTORY_PATH` still configure the
  file backend, and are unused when the database is.
- Nothing rotates or deletes rows. Retention is an operational task; see
  `docs/observability-runbook.md` for the disk-monitoring recommendation.

### 10.3 Routes

| Route | What it shows |
| ------------------------------ | ------------------------------------------------ |
| `/observability` | Metrics, SLO state, data quality, run lookup form |
| `/observability/run?runId=...` | Every event of one run, and its trace |
| `/observability/alerts` | Alert history, current SLO state |

The API endpoints are `GET /api/v1/observability/health`,
`GET /api/v1/observability/metrics[?from&to]`,
`GET /api/v1/observability/runs/:runId` and
`GET /api/v1/observability/alerts`. There is no write route.

### 10.4 Read-only access

There is no global operator role in the data model. Access is an explicit
configuration: `OBSERVABILITY_OPERATOR_USER_IDS`, a comma-separated list of user
ids. Its default is empty, so a deployment that does not configure it exposes
nothing. An unauthenticated request gets `401`; a signed-in user who is not on
the list gets `403`. The check is a backend guard (`OperatorGuard`), not a hidden
page. An examiner reads it with a read-only account whose id is on that list.

### 10.5 Run lookup and trace limitations

A run lookup returns only events whose `runId` matches exactly (bounded to 500
events). The trace orders events by their recorded timestamp and shows, per
step, the event timestamp, recorded duration, status, structure verdicts, repair
round, validator codes and limit reason.

It cannot show a start time for a completed span, and it cannot pair a
`started` span with its completion: the events carry **no span id**. It says so
in `trace.limitations` instead of inventing the pair. The smallest future fix is
a `spanId` attribute on the start/completion event pairs.

### 10.6 Metrics and unavailable metrics

The dashboard renders the Phase 2.2 snapshot directly. Unavailable today:

- **Model spend vs cap**: the model id (`gemini:<model>`) and token counts (when
  the provider reports them) are real, but the repository has no reviewed price
  table and no configured cap. The dashboard shows the reason, never `0`.

### 10.7 The SLO

> **SLO: At least 90% of eligible production planning runs complete within 60
> seconds, over a rolling 24-hour window.**

- **Eligible**: a run with a valid `run.started` timestamp in the window,
  exactly one distinct terminal event, and one valid duration.
- **Good**: terminal `run.completed` **and** `durationMs <= 60 000`.
- **Terminal statuses**: completed counts as good (if fast) or slow; incomplete,
  failed, timed-out and limit-stopped count as not good.
- **Excluded and reported**: in-flight (no terminal event), ambiguous
  (contradictory terminal events), and invalid duration. None is counted as a
  success.
- **Threshold**: the recorded `durationMs`, measured on a monotonic clock, never
  the timestamp difference.
- **Percentage**: good / eligible * 100, truncated to one decimal.
- **Minimum sample**: 10 eligible runs; below that the state is
  `INSUFFICIENT_DATA`, which is neither healthy nor breached.
- **Window**: `[now - 24h, now]`, evaluated in UTC.

The SLO is implemented in `apps/api/src/observability/slo.ts`.

### 10.8 The alert

- Rule `ALERT-SLO-PLAN-LATENCY` (severity `warning`) fires when the SLO state is
  `BREACHED`.
- One alert per continuous breach: `alertId` is `ALERT-SLO-PLAN-LATENCY:<opening
timestamp>`, and later evaluations append an `updated` entry with the same id
  rather than a second alert.
- **Recovery**: when the SLO is healthy again, one `resolved` entry is written
  and the alert closes.
- `INSUFFICIENT_DATA` neither opens nor resolves: not knowing is not health.
- The history is append-only; a write failure is reported and never crashes
  the caller.
- **`source`**: `production` only when the scheduled evaluator in the
  deployment recorded it; `rehearsal` for a controlled rehearsal. The field is
  never rewritten afterwards, so a rehearsal stays labelled as one.

Evaluate it with:

```bash
npm run alert:evaluate --workspace=api              # production evaluation
npm run alert:evaluate --workspace=api -- --rehearsal # a labelled rehearsal
```

In the deployment the same command runs on a schedule (see 10.11), so nobody
has to invoke it by hand.

### 10.9 How to verify an alert

1. Note a run's `run.started` / terminal timestamps in the telemetry store.
2. Run the evaluator (or wait for the scheduled run).
3. Read the alert history: `timestamp` is the evaluation instant, `windowEnd`
   equals it, and the run timestamps from step 1 must fall inside
   `windowStart`..`windowEnd`. `eligible` and `good` must match the runs
   counted in that window.
4. In the dashboard, `/observability/alerts` shows the same entry.

A **rehearsal** entry has `source: "rehearsal"`: it proves the mechanism works
end to end, and it is not production evidence. A production alert requires the
scheduled evaluator to run against real traffic.

### 10.10 Deployment limitations

- The dashboard shows what the configured store contains; with no telemetry it
  shows an explicit empty source, not zeros.
- The scheduler is external (GitHub Actions), so the API can report that it is
  configured but never when it will run next.

### 10.11 Durable operation, scheduling and concurrency (Phase 2.4)

- **Scheduler**: `.github/workflows/observability-evaluate.yml`, every 15
  minutes, plus a manual dispatch. It runs the real CLI; it reimplements
  nothing. GitHub may delay a scheduled run, so the interval is a target.
- **Lease**: one evaluation at a time, held in the `ObservabilityLease` row and
  taken with a conditional update (atomic in PostgreSQL). A second invocation is
  skipped (`skipped_locked`, exit code `3`), never run in parallel. The lease
  expires, so a crashed holder blocks the next run only until then.
- **Idempotency**: the alert entry's `dedupeKey` is unique, so a retry that
  recomputes the same transition collides instead of appending a duplicate.
  This is idempotent processing, not exactly-once execution.
- **Execution record**: every run appends to `ObservabilityEvaluation`
  (timestamp, source, outcome, SLO state, measured values, transition), which
  is what `GET /observability/health` reports.
- **Sources**: `production` for the scheduled evaluator, `rehearsal` for
  `--rehearsal`. The dashboard shows the field per entry; a rehearsal is never
  presented as production evidence.

## 11. Known gaps, reserved for a later phase

- **Production alert evidence**: the scheduler is configured, but an alert is
  only production evidence once it was recorded by a scheduled run in the
  deployment. A rehearsal is not one.
- **Model cost**: needs a reviewed price table and a configured cap.
- **Deep output-schema validation**: `outputStructure` checks the `ToolResult`
  envelope only, because no tool declares a data schema yet.
- **Request-open and Save events**: implemented in Phase 3.1, see section 12.
- **Span pairing**: events carry no span id, so a started span cannot be
  matched to its completion; `startedWithoutCompletion` is a run-level
  difference, not a per-call pairing.

## 12. Request lifecycle: measuring Agent vs Manual (Phase 3.1)

This section defines the measurement PA#5 criterion 4 asks for: one planning
request, timed from the moment it is opened to the moment its schedule is saved,
in both modes. It makes the experiment **measurable**; it does not run it, and
criterion 4 is not claimed as complete.

### 12.1 The start boundary, per mode

| Mode | The user/system action that starts the measurement |
| ---------- | ---------------------------------------------------------------------------------- |
| Agent | The user opens `/plan`, the planning request page, before typing anything. |
| Manual | The user opens `/plan/manual`, the manual planner page, before adding anything. |

Both pages call `POST /api/v1/request-lifecycle/opened` with their own mode while
they render, and the API records `request.opened` with its own clock.

**Why these two are equivalent:** each is the server-rendered entry page of one
planning request in its mode, reached before any authoring, any model call, any
draft and any edit. Neither is an API submission, so neither mode is favoured:
the agent's generation time and the person's assembly time are both *inside*
the interval. A boundary at submission time would have excluded the person's
authoring work entirely, which is the bulk of manual mode, and would have
compared agent latency against a review-only edit.

**Known limitation:** a page reload opens a new request (the id is minted per
page render), and the interval includes time the user spends away from the
screen. Section 12.8 says what that means for the experiment.

### 12.2 The successful Save boundary

`plan.saved` is emitted in `PlansController.savePlan`, on the `201 Created` path
only, after `publicationRepository.create` has committed the publication and
before the response is returned. It is the one place a completion is written.

Never recorded as `plan.saved`:

| Outcome | Status | Why |
| -------------------------------------- | ------ | --------------------------------------- |
| Validation rejection (validator/budget) | `422` | No publication exists. |
| Stale revision | `412` | The user has not seen the current draft. |
| State or key conflict | `409` | Nothing was published. |
| Not confirmed / not found / unauthorized | `409`/`404` | Nothing was published. |
| Idempotency replay of the same request | `200` | The publication already existed. |
| Already published by another key | `200` | No new publication was created. |
| Network error / lost response | none | No answer, so no event. |

The two `200` cases are successes for the user but not new completions, so
they emit nothing: a retry can never inflate the completion count.

### 12.3 Request id lifecycle and propagation

1. The API mints it (`randomUUID()`) when the request is opened, and returns it
   to the page.
2. The page puts it (and the mode) in hidden form fields, so every intent of
   the form carries it: starting a run, confirming an incomplete draft, adding
   stops manually.
3. `POST /plans` stores it on the plan (`Plan.requestId`, `Plan.mode`), in the
   same transaction as the first revision.
4. `PATCH /plans/:id` **never** rewrites it: the edit belongs to the request
   that opened it. `PlanDraftService.update` copies the stored plan, and the
   Prisma repository deliberately omits both columns from its `update`.
5. Save reads it from the stored plan, never from the request.

Consequences: one id per request, not one per edit; the id survives an
arbitrary number of revisions; and it is the same id for the agent's draft and
for the manual one. Two independent requests always have different ids,
because each is a fresh UUID.

### 12.4 Mode assignment

`mode` is `agent` or `manual`, and it is **never defaulted**:

- For the lifecycle events it is required. `buildTelemetryEvent` returns null
  (the event is dropped) when a `mode: 'request'` event has no valid mode or no
  `requestId`, and `POST /request-lifecycle/opened` answers `400 INVALID_MODE`
  for an unknown value.
- For every other event the mode is `agent` by construction, because only the
  agent loop emits them; a caller that passes another mode is ignored.
- The API accepts the mode on `POST /plans` only as one of the two values, and
  stores it beside the id. Save never trusts a client-supplied mode.

### 12.5 Timestamp source and the duration formula

Both events are stamped by the API's wall clock (`Date.now()` through the
recorder), never by the browser. The duration is

```
request-open-to-save = plan.saved.timestamp - request.opened.timestamp
```

computed by `measureRequestLifecycle` in
`apps/api/src/observability/request-lifecycle.ts`, a pure function over events.

Note that this is a difference of two wall-clock timestamps, by necessity: the
two events are separated by minutes and by an HTTP round trip, so no process
holds a monotonic mark across them. `durationMs` on a run span stays
monotonic-clock based. An NTP step during a request could therefore make one
duration wrong; a negative one is rejected (12.6) rather than counted.

### 12.6 Missing, duplicated, mismatched and invalid pairs

Events are paired **only** by `requestId`. A pair is excluded and reported, never
filled with `0`, when:

| Issue | Meaning |
| ------------------ | -------------------------------------------------------------- |
| `MISSING_OPEN` | A Save with no open for its id. |
| `MISSING_SAVE` | An opened request with no Save: abandoned, failed or still open. |
| `DUPLICATE_EVENT` | More than one open or more than one Save for one id. |
| `MODE_MISMATCH` | The two events disagree about the mode; counted in neither. |
| `NEGATIVE_DURATION` | The Save is not strictly after the open (zero included). |
| `INVALID_TIMESTAMP` | A timestamp that is not UTC ISO 8601 with milliseconds. |

The report keeps every measurement (`requestId`, `mode`, `planId`, both
timestamps, `durationMs`), so the lecturer can inspect one line rather than a
summary, and it summarises each mode **separately** (count, median, mean, min,
max). The headline ratio is `median(agent) / median(manual)`, the number the
criterion names; it is null unless both modes have a median, and it is never
the median of per-request ratios.

### 12.7 How to reproduce the experiment

For each of the ten requests, in both modes, alternating which mode goes first:

1. Open the mode's page; note the `request.opened` line (id and time).
2. Build the schedule, edit as needed, press Save once it succeeds.
3. Keep the `plan.saved` line with the same `requestId`.
4. Compute the duration per mode, then the median ratio.

The raw lines are the evidence. A request whose Save failed and was retried
still has one `plan.saved` (the retry replays), so its duration is the first
successful publication.

### 12.8 Known limitations

- The start boundary is a page open, so a reload starts a new request and idle
  time is counted. The experiment should note reloads and avoid them.
- No aggregate is persisted or shown in the dashboard: the report is computed
  from the events. A dashboard tile would be a later phase.
- `mode` on the plan is written from the client-echoed value at draft creation
  (the API validates it is one of the two). A caller could mislabel its own
  request at creation, but cannot change it afterwards, and cannot change it at
  Save.
- The agent's run spans and the lifecycle events share one stream but not one
  id: `runId` is the agent's own id, `requestId` is the lifecycle id. Joining
  them is a later improvement (the draft's request id would have to reach the
  run).

## 13. Lifecycle verification (Phase 3.2)

This section records what was actually observed, not what was expected. Every
row below was produced by running the application, not by reading it.

### 13.1 Page-open semantics

Measured with the real Next.js 16 dev server (`partialPrefetching`,
`cacheComponents`) rendering the real pages against a recording API stub that
logged every call.

| Behaviour | Observed | Verdict |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Direct navigation to `/plan` | Exactly one `POST /request-lifecycle/opened`, with `mode: agent`. | Correct |
| Direct navigation to `/plan/manual` | Exactly one open, `mode: manual`. | Correct |
| Client-side navigation (in-page link from `/plan` to `/plan/manual`) | Exactly one open for the target page. | Correct |
| Refresh / reload | A **new** open and a **new** request id, as documented in 12.8. | Known limitation, unchanged |
| Duplicate SSR render | Not observed: one open per navigation. The open happens once in the page's server render, and no client effect repeats it. | No duplicate |
| Route prefetch | Not established. Prefetching is a client behaviour, and hand-written RSC requests without a valid router state tree are answered `307` by Next, so they do not render the page. Prefetch did not create an open in any test, but a browser-driven prefetch was not isolated from a navigation. | **Not fully verified** |

React Strict Mode double-renders client components; it does not double-invoke a
server component's render, which matches the single open observed. The open is
not in a `useEffect`, so a client rerender cannot repeat it.

### 13.2 Mode trust boundary

| Risk | Actual behaviour | Evidence |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Client chooses the mode | `POST /plans` accepts `requestId` + `mode` from the body and stores them verbatim (`plan-draft.service.ts:158`). Nothing checks that the id was minted by the open endpoint, or that the mode matches the open's mode. | Live API: a request opened as `manual` was accepted as a draft labelled `agent`, and the row stored `mode=agent` for that `manual` request id. |
| Mode changed after creation | `PATCH` omits both columns, so the stored identity cannot be rewritten by an edit. | PPI-14 (integration, PostgreSQL): an update carrying a different id and mode leaves the stored ones unchanged. |
| Save trusts the client | Save reads `latestPlan.requestId`/`mode` from the database, never from the request body. | `plans.controller.ts` Save path; LC tests. |

The caller here is the server-rendered page, so in normal use the mode is
accurate. The remaining gap is that the API cannot *prove* it: a caller with a
valid session could mislabel its own request. Closing it needs a persisted
record of minted request ids (a new table) checked at draft creation, which is
an architectural change and was not made in this phase.

### 13.3 Save boundary

`plan.saved` is emitted after `publicationRepository.create` and only on `201`.
Replays (`200`), already-published revisions (`200`), `412`, `409`, `422` and
network failures emit nothing; the LC E2E tests cover each. The event reads the
stored plan, so a client cannot supply its own completion time.

### 13.4 Migration and persistence (disposable PostgreSQL)

Run against a throw-away `postgres:16-alpine` container, never the shared
`awad-postgres` (which was not running and was not touched).

| Check | Result |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Migration applies to a fresh database (`prisma migrate deploy`) | Passed, all 7 migrations, exit 0 |
| Migration applies to a database at the previous schema state (all earlier migrations, then only `20261220060000_plan_request_lifecycle`) | Passed: 0 lifecycle columns before, both nullable columns after |
| Legacy Plan without metadata | Passed: a row with `NULL` `requestId`/`mode` is accepted and reads back as unmeasured |
| Agent and Manual plans keep distinct request ids | Passed (PPI-16) |
| Metadata survives an edit | Passed (PPI-14) |
| Metadata readable by a new client (restarted process) | Passed (PPI-14 reads with a fresh repository instance; all integration cases read with a different instance than the writer) |
| Full integration suite on that database | 14 files, 90 tests passed (after the dataset import the suite requires; without it, 12 place/menu-dependent tests fail, which is the documented prerequisite, not this change) |

### 13.5 Measurement integrity

`request-lifecycle.spec.ts` now has RL-01..18. Added in this phase: RL-16 (a
duplicated open is excluded, not resolved by picking one), RL-17 (an event with
no request id appears as `<missing-request-id>`, not an `undefined` bucket) and
RL-18 (a Save whose mode disagrees is counted in neither mode). Both modes are
summarised separately, and no invalid pair is converted to zero.



## 14. Request identity trust boundary (Phase 3.3)

Section 13.2 recorded a real defect: the API stored whatever `mode` a caller
sent with a draft, so a request opened as `manual` could be created as an
`agent` plan. This section describes the fix and how it was verified.

### 14.1 What changed

`POST /request-lifecycle/opened` now writes the request it mints to a
`PlanningRequest` row before emitting `request.opened`:

| Column | Meaning |
| ------------- | ------------------------------------------------------------------- |
| `id` | The request id (`randomUUID()`), the primary key. |
| `mode` | `agent` or `manual`, as recorded by the server. |
| `ownerId` | The user who opened it (foreign key to `User`, cascade on delete). |
| `createdAt` | When the server recorded it. |

`POST /plans` now verifies a submitted `requestId` against that row instead of
trusting the body:

- The id must exist. A fabricated UUID is refused.
- The row's owner must be the caller. Another user's id is reported as
  *unknown* (`400 INVALID_REQUEST_LIFECYCLE`), never as forbidden, so an
  existing id cannot be probed for.
- The row's mode must equal the mode in the body. A mismatch is refused.
- The stored mode is what the plan gets, so the body's value can only ever
  echo the truth.
- A request already bound to a plan is refused.

`Plan.requestId` gained a unique index, so one request backs at most one plan.
PostgreSQL allows many `NULL`s in a unique index, so unmeasured (legacy) plans
are unaffected. The rejection is a database constraint, not only an
application check, so two concurrent creates cannot both succeed.

### 14.2 What did not change

- `PATCH` still never writes `requestId` or `mode` (`prisma-plan.repository.ts`),
  so an edit cannot re-attribute a request.
- Save still reads the stored plan, so it uses the persisted identity.
- A draft created without a request id is still allowed and unmeasured;
  the registry is only consulted when one is sent.

### 14.3 Expiry and abandonment

No TTL was added. The rows are the audit trail the per-mode durations are
computed from, and deleting them would delete the evidence. An abandoned
request is simply a row with no plan: it measures nothing, because
`measureRequestLifecycle` only pairs an open with a Save. This is a deliberate
limitation, documented rather than filled with an arbitrary expiry.

### 14.4 Verification

| Check | Result |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Defect reproduced before the fix (LC-16, `manual` open sent as `agent`) | Failed as expected: `expected 201 not to be 201` |
| LC-16 after the fix | Passes |
| Agent request creates an agent plan / manual creates manual | Passes (LC-01, LC-02, LC-06, LC-08) |
| `manual` request cannot create an `agent` plan and vice versa | Passes (LC-16, LC-17) |
| Unknown / fabricated request id refused | Passes (LC-18) |
| One request cannot create two plans | Passes (LC-19) |
| Another user'"'"'s request id refused, indistinguishable from unknown | Passes (LC-20) |
| Invalid open mode records nothing | Passes (LC-21) |
| Registry survives a restart (fresh repository instance reads it) | Passes (PRI-01) |
| Unique constraint enforced by PostgreSQL, asserted by constraint name | Passes (PRI-03) |
| Legacy plans without metadata still read | Passes (PRI-05) |
| Migration on a fresh database, no schema drift | `No difference detected` |
| Migration on a database built from every earlier migration | Applied, exit 0 |

The request lifecycle E2E file now has LC-01..21.

### 15.1 ODS-07 root cause (Phase 3.4)

`ODS-07` asserts that when two `evaluateOnce` executions run concurrently, one
holds the lease and records an alert while the other skips as
`skipped_locked`. It failed intermittently with `expected [] to have a length of
1`, and `ODS-04` failed alongside it on duplicate alert appends.

Root cause is test isolation, not concurrency in the product. Alert ids and
dedupe keys are derived from the evaluation instant
(`ALERT_RULE.id + ':' + now`), and the spec used one hardcoded `NOW`. Two spec
files sharing one database therefore wrote identical alert rows, and the
`afterAll` cleanup of the first file deleted rows the second was still asserting
on. The lease logic itself was never at fault.

Fix: the evaluated instant is offset by a random amount per run, so each file
owns its rows while every offset stays relative to it and the assertions are
unchanged. No timeout was raised, no assertion was weakened, nothing was
skipped.

| Check | Result |
| ----- | ------ |
| Parallel runs of the observability integration files, after the fix | 6 runs, 6 passed, 0 failed |
| Full integration suite on disposable PostgreSQL | 15 files, 98 tests passed |
| Parallel runs with the fixed instant restored (reproduction attempt) | 4 runs, 0 failed - the failure is intermittent and did not reproduce this time |
| Serial runs of the same files | 8 runs, 0 failed |

Earlier in the same phase, before the fix, 5 of 5 parallel runs failed on
`observability-storage.integration-spec.ts:337`. The reproduction is
intermittent by nature, so the evidence for the root cause is the failure mode
(shared alert ids and cross-file cleanup) plus the absence of failures after
isolating the instant, not a guaranteed red-then-green on demand.
