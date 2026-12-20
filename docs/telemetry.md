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
- `mode`: `agent` (manual mode does not exist yet).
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
- **Request-open and Save events**, for the Agent vs Manual comparison. Manual
  Mode is implemented (`/plan/manual`), but nothing records when a request was
  opened or when Save was pressed, so request-open-to-Save time cannot be
  measured from system events yet. What *can* be measured today, for both
  modes, is the terminal `run.*` event's own `durationMs` (agent runs) and the
  plan revision number from the draft lifecycle (one edit per `PATCH`). Those
  are not the same measurement as criterion 4 asks for, and are not reported as
  if they were.
- **Manual mode instrumentation**: the `mode` field exists but has one value
  (`agent`): a manual plan produces no run, and no event is emitted on the
  draft or Save path, so a manual request is not represented in the stream.
- **Span pairing**: events carry no span id, so a started span cannot be
  matched to its completion; `startedWithoutCompletion` is a run-level
  difference, not a per-call pairing.
