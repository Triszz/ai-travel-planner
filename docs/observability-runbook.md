# Operator runbook: observability

How to read what the API recorded, what runs it, and what it cannot tell you.
Definitions live in `docs/telemetry.md` (sections 9-10); this is the short
version for someone on call.

## 1. The actual hosting architecture

| Part | Where | Notes |
| -------- | --------------------- | -------------------------------------------- |
| Web | Vercel | Next.js; server actions only |
| API | Render, Web Service | Docker image from `apps/api/Dockerfile`, **Free** plan |
| Database | Supabase | PostgreSQL, reached through `DATABASE_URL` |
| Scheduler | GitHub Actions | `.github/workflows/observability-evaluate.yml` |

The API is a **single instance** on the free plan, and it spins down after 15
minutes without traffic. Its filesystem is **ephemeral**: local files are lost on
every restart, redeploy and spin-down. That is why telemetry and alert history
live in the database, not on disk.

`docker-compose.prod.yml` in this repository is a self-hosting option, not the
deployment the team runs. Do not read it as production configuration.

## 2. Where the data is

Storage is chosen by one rule (`apps/api/src/observability/config.ts`), and it
**fails closed**:

| Situation | Result |
| ---------------------------------------------- | ------------------------------- |
| `NODE_ENV=production`, `OBSERVABILITY_STORAGE` unset | PostgreSQL, and `DATABASE_URL` is **required** |
| `NODE_ENV=production`, `OBSERVABILITY_STORAGE=file` | **Refused** (startup/config error) |
| `OBSERVABILITY_STORAGE=postgresql`, no valid `DATABASE_URL` | **Refused** |
| `OBSERVABILITY_STORAGE` set to anything else | **Refused** |
| Not production, no `DATABASE_URL` | JSONL files (local development, tests) |
| Not production, `DATABASE_URL` present | PostgreSQL |

Production never falls back to JSONL: the deployed filesystem is ephemeral, so
a silent fallback would lose the evidence while looking healthy. An error never
contains the connection string.

| What | Where in the deployment | File-backend variable | Default |
| ----------------- | ---------------------- | ------------------------ | ------------------------------------- |
| Telemetry events | `TelemetryEvent` table | `AGENT_TELEMETRY_PATH` | `apps/api/logs/agent-telemetry.jsonl` |
| Alert history | `AlertHistory` table | `AGENT_ALERT_HISTORY_PATH` | `apps/api/logs/agent-alerts.jsonl` |
| Evaluator lease | `ObservabilityLease` row | `AGENT_OBSERVABILITY_STATE_PATH` | `apps/api/logs/agent-evaluator.state.jsonl` |
| Execution records | `ObservabilityEvaluation` table | (in memory) | |
| Operators | `OBSERVABILITY_OPERATOR_USER_IDS` environment variable, on the API | | empty (nobody) |

The telemetry payload keeps the JSONL shape, so the same reader handles both.
Connection strings and key values are never written in this runbook or in a log.

### Local development (JSONL)

From a checkout, with no `DATABASE_URL`:

```bash
npm run start:dev --workspace=api   # writes to apps/api/logs/*.jsonl
```

To pin it explicitly, set `OBSERVABILITY_STORAGE=file`. That setting is refused
in production.

## 2a. Deployment settings (dashboard configuration, not in this repository)

These are set in dashboards and cannot be completed from the repository. They
are **configured but not verified in production** until someone does it and
checks the result.

**Render (the API service):**

| Setting | Value |
| ------------------------------ | ------------------------------------- |
| `DATABASE_URL` | the Supabase connection string (a Secret) |
| `OBSERVABILITY_STORAGE` | `postgresql` |
| `OBSERVABILITY_SCHEDULER` | `github-actions` |
| `OBSERVABILITY_SCHEDULER_INTERVAL_MINUTES` | `15` |
| `OBSERVABILITY_OPERATOR_USER_IDS` | the operator user ids, comma-separated |
| `NODE_ENV` | `production` (already set by the image) |

**GitHub Environment `observability`:**

| Kind | Name | Value |
| -------- | --------------------- | ---------------------------------------- |
| Secret | `DATABASE_URL` | the Supabase connection string |
| Variable | `OBSERVABILITY_OPERATOR_USER_IDS` | optional |

`DATABASE_URL` is a **Secret**, never a Variable: a Variable is shown in the
run's environment summary.

## 3. Read-only access

Add the examiner's (or your own) user id to `OBSERVABILITY_OPERATOR_USER_IDS`,
comma-separated, and restart the API. It grants reading only: the observability
routes have no write method. `401` means no valid session; `403` means the
session is valid but the account is not an operator.

## 4. The dashboard

- `/observability`: metrics, SLO state, data-quality warnings, run lookup.
- `/observability/run?runId=<id>`: every event of one run, and its trace.
- `/observability/alerts`: alert history and the current SLO state.

Every page states its time range and that times are UTC. A metric with no sample
says so; a metric that cannot be computed shows its reason (e.g. model spend).

## 5. Find a run and read a trace

Copy the `runId` from a response, an error report or the log, and paste it into
the lookup form. It must be 1-64 characters of `[A-Za-z0-9_.:-]`. The lookup
matches the id exactly and is capped at 500 events.

What a trace **cannot** show: when a completed span started, or which `started`
span belongs to which completion. The events carry no span id. A `started` span
with no later completion is marked "thiếu kết thúc" rather than assumed to have
succeeded.

## 6. The SLO

"At least 90% of eligible planning runs complete within 60 s, over a rolling
24-hour window". The dashboard shows the achieved percentage, the eligible count,
and the excluded runs. **`INSUFFICIENT_DATA` is not healthy**: it means fewer
than 10 eligible runs, and it neither opens nor resolves an alert.

## 7. The scheduler

- **Mechanism**: GitHub Actions, cron `*/15 * * * *` (every 15 minutes), plus a
  manual dispatch with an optional `rehearsal` input.
- **Configuration**: a GitHub Environment named `observability` holding the
  `DATABASE_URL` variable. A scheduled run may be delayed by GitHub under load,
  so the interval is a target, not a guarantee.
- **What it runs**: the real CLI, `npm run alert:evaluate --workspace=api`.
- **Exit codes**: `0` recorded (or nothing to record), `1` could not record,
  `3` skipped because another run held the lease.

### Verify the scheduler ran

1. Open the workflow's run history in GitHub Actions ("Observability
   evaluation"). Each run lists the CLI's summary line, for example
   `evaluation 2026-12-20T05:00:00.000Z source=production outcome=recorded ...`.
2. Or read the last record from the API: `GET /api/v1/observability/health`
   (as an operator) reports `lastEvaluation` with its timestamp, source and
   outcome.

The API never shows a next-run time: the scheduler is external, so it cannot
know one. `scheduler.nextRunKnown` is `false` for that reason, not because
something is missing.

### Investigating a workflow failure

1. Open the failed run in GitHub Actions. The "Evaluate the SLO" step prints one
   summary line, e.g.
   `evaluation ... outcome=recorded slo=BREACHED ... transition=opened ...`.
2. **`configuration error:` / exit `2`**: the storage settings are wrong. Check
   that `DATABASE_URL` is set as an Environment **Secret** and that it is a
   PostgreSQL URL. The message names the problem, never the value.
3. **exit `1`**: the evaluation ran but could not record. Usually the database
   is unreachable or the migration is not applied. Check Supabase, then
   `GET /api/v1/observability/health`.
4. **exit `3` (`skipped_locked`)**: another run held the lease. This is not a
   failure. If it repeats for long, see the next paragraph.

### An expired or stuck lease

The lease is a row in `ObservabilityLease` with an expiry (5 minutes). A crashed
run stops blocking the next one once it expires, so normally nothing is needed.
If runs keep reporting `skipped_locked` past the expiry, read the row (name,
holder, `expiresAt`) with `SELECT * FROM "ObservabilityLease";` and delete it
only if `expiresAt` is in the past and no evaluation is running:
`DELETE FROM "ObservabilityLease" WHERE name = 'slo-evaluator' AND "expiresAt" < now();`
Deleting a live lease could let two evaluations run at once.

## 8. Inspect the last evaluation

- Dashboard or API: `/observability` and `GET /api/v1/observability/health`.
- `healthy: false` comes with a `problems` list, which is a measurement, not a
  guess: unavailable storage, a failed last run, a run older than the interval
  plus an hour, no configured scheduler, or a production process on the file
  backend.

## 9. Verify an alert and its recovery

1. Note the `run.started` and terminal timestamps of the runs in the window.
2. Wait for a scheduled evaluation, or run `npm run alert:evaluate --workspace=api`.
3. Read the alert history (`/observability/alerts`, or the `AlertHistory`
   table): `timestamp` is the evaluation instant and equals `windowEnd`; the
   runs from step 1 must fall inside `windowStart`..`windowEnd`; `eligible` and
   `good` must match them.
4. **Recovery**: when the SLO is healthy again, one `resolved` entry with the
   same `alertId` is written and the alert closes. Later healthy evaluations
   write nothing.

Only an entry written by the scheduled evaluator (`source: "production"`) is
production evidence. `source: "rehearsal"` proves the mechanism works, and
nothing more.

## 10. Storage unavailable: what happens and what to do

- **Telemetry unreadable**: the dashboard reports `source.available: false` with
  a code, and the metrics are empty (not zero). An evaluation records
  `insufficient_data` and opens or resolves nothing: an unreadable stream is not
  health.
- **Alert history unwritable**: the evaluation records `failed` and exits `1`.
  The workflow run turns red. Nothing is retried silently, and no partial entry
  is left behind (each entry is one row).
- **A planning run never fails because of telemetry.** The durable sink swallows
  a write failure and is bounded, so a dead database cannot grow memory or delay
  a plan. The cost of that choice is a gap in the stream, which is the honest
  trade: the plan matters more than its evidence.

Recovery: check the database is reachable (Supabase status page, the API's
health route), then let the next scheduled run proceed. The evaluator is
idempotent, so a rerun after the outage records the current state; it does not
replay every missed window, and the gap is visible as missing telemetry.

## 11. Backup and retention

- **Retention**: nothing rotates or deletes rows. Disk use grows with traffic,
  so watch the database's size in the Supabase dashboard and archive or prune
  old `TelemetryEvent` rows deliberately, never automatically while marking is
  in progress.
- **Backup**: the database is the durable copy. Supabase's own backups are the
  recovery mechanism; there is no second copy written by this application.
- Do not delete recent telemetry or alert history while PA#5 is being marked.

## 12. Deployment rollback

1. Render: redeploy the previous image from the service's deploy history
   ("Rollback" on the Events page). The API is stateless, so this only restores
   code.
2. GitHub Actions: disable the workflow (Actions -> Observability evaluation ->
   Disable workflow) to stop evaluations. The lease expires on its own within 5
   minutes, so a killed run does not block the next one.
3. Vercel: promote the previous deployment from the project's Deployments page.
4. **The data is never part of a rollback**: telemetry and alert history are in
   the database and are not touched by redeploying an older image. The migration
   only adds tables, so an older image still runs.
5. **Settings are not part of an image rollback.** If a storage setting must be
   reverted, change it in the dashboard and restart. Note that `DATABASE_URL` in
   the GitHub environment is read from **Secrets**: if an older configuration
   put it in a Variable, add the Secret before removing the Variable, or the
   scheduled run fails closed with `configuration error` (which is the intended
   behavior, not a silent fallback).

## 13. Known limitations

- Scheduled runs depend on GitHub's scheduler: a delayed run is not a failure.
- The API is a single free-tier instance that sleeps after 15 minutes idle; the
  dashboard's first request after a pause can take about a minute.
- Concurrent evaluation is prevented by a database lease, not by an exactly-once
  guarantee: the design is idempotent processing.
- No production alert may exist yet: see `docs/telemetry.md` section 11.
- The file backend's lease is single-host only, and its execution log is
  in-memory. It is for local development, not for the deployment.
- **Model spend:** the cap ledger is in-process. It is exact for one API
  instance, which is what the deployment runs; a second instance would have
  its own budget, and a shared cap would need a database-backed ledger.
- **Model spend:** a real plan cost **has** been measured on 2026-12-23 against
  the live provider: request `d01`, run id
  `56b9d0b9-eb1c-4ca1-8128-85af4c520893`, model `gemini:gemini-3.5-flash-lite`,
  13 841 input + 444 output tokens over 6 model calls, **5 262 micro-USD
  ($0.005262)** at pricing version `2026-12-13.1`. The figure agrees across
  `run-summary.json`, the run trace, the metrics read model and the price
  arithmetic. Other runs of the same request cost 9 655 and 10 692 micro-USD, so
  it is one measurement, not a bound.
- **Model spend:** the cost of a run is priced once from the run's summed
  tokens, never by adding the per-call costs: each call is rounded to a whole
  micro-USD, and summing rounded values drifts from the price of the sum
  (`agent-loop.spec.ts` AL-45 pins this). The CLI now writes the same telemetry
  spans as the API, so a CLI run can be inspected as a trace.
- **Alert delivery:** the webhook notifier is best-effort. A failed delivery is
  logged and counted, never retried across processes, and no deployed
  destination has been verified.

## 13a. What has actually been verified

Three different kinds of evidence, kept apart on purpose:

1. **Verified locally** (unit tests, the real CLI on the file backend): the
   storage rule and its fail-closed errors, lease exclusion, retry idempotency,
   recovery recorded once, insufficient data, source labelling, health fields,
   operator-only access.
2. **Verified with disposable PostgreSQL** (a throwaway `postgres:17` container,
   the new migration applied, then removed): telemetry and alert history
   readable from brand-new store instances, dedupe on a repeated transition,
   one winner of two concurrent lease attempts, an expired lease reclaimed, and
   a concurrent evaluator pair producing exactly one alert opening.
3. **Configured but not yet verified in production**: the Render environment
   values above, the GitHub Environment `observability` Secret, and any
   scheduled run or production alert. The workflow has not run against the
   deployment from here, and no Render or GitHub configuration has been
   completed by this work.

## 14. Common states

| Symptom | Meaning |
| ------------------------- | ------------------------------------------------------------------------ |
| `source.available: false` | The telemetry store is missing or unreadable; metrics are empty, not zero |
| `parseErrors` listed | Broken lines were skipped; the rest was still read |
| `dataQuality.issues` | Duplicate, missing or contradictory events, reported not repaired |
| `INSUFFICIENT_DATA` | Fewer than 10 eligible runs; the SLO is not evaluated |
| `outcome=skipped_locked` | Another evaluation held the lease; this one did nothing |
| `outcome=failed` | The alert could not be recorded; the history is unchanged |
| Spend "không có sẵn" | No model call in the window, or a call whose model is not in the price table (`UNKNOWN_MODEL`) or whose usage is missing (`NO_USAGE`, `UNKNOWN_TOKEN_SPLIT`). The figure is unavailable, never zero |
| Cap badge `không giới hạn` | `MODEL_SPEND_CAP_USD=0`: no cap is configured, so nothing is refused on cost |
| Run ends with `SPEND_CAP` | The ledger refused the reservation for the next model call: the cap is reached, or the model has no price and the policy is `refuse`. No call was made. Raise the cap or set `MODEL_SPEND_CAP_UNKNOWN_COST=allow` |
| No notification arrived | Expected unless `ALERT_WEBHOOK_URL` is set. The alert is always recorded in `AlertHistory`; delivery is best-effort and its failures are logged, never silent |
