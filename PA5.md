# PA#5 — Final Build and Operations

## 1. Production deployment

| Component | URL |
|---|---|
| Frontend (Vercel) | https://ai-travel-planner-wine-psi.vercel.app/ |
| Backend API (Render) | https://ai-travel-planner-ho4t.onrender.com/ |

**Deployed branch:** `main`

**Deployed commit:**
`0d07946c33782ea118d3ece2ca805622b7035415`

**Version verification:**
- Frontend footer displays `Build 0d07946`.
- Render reports commit `0d07946c33782ea118d3ece2ca805622b7035415`.
- Frontend loads and communicates with the API.

## 2. Deployment and rollback

- Deployment platform: Vercel (frontend), Render (API).
- Source branch: `main`.
- Deployment commit: `0d07946`.
- Rollback procedure: see [Observability Operator Runbook — Deployment rollback](docs/observability-runbook.md#12-deployment-rollback).

## 3. Observability

- Observability API metrics: `/api/v1/observability/metrics`.
- Run trace: `/api/v1/observability/runs/:runId`.
- Alert history: `/api/v1/observability/alerts`.
- Operator access and setup: [Observability Runbook](docs/observability-runbook.md).
- Telemetry event schema and measurement definitions: [Telemetry documentation](docs/telemetry.md).

**SLO:** At least 90% of eligible production planning runs complete within 60 seconds over a rolling 24-hour window, with at least 10 eligible runs.

**Production metrics snapshot (2026-12-24):**
- 3 eligible runs were recorded in the 24-hour window; all 3 failed.
- The SLO state was `INSUFFICIENT_DATA`, because at least 10 eligible runs are required.
- Spend cap: USD 5.00; reported spend and reservations were both USD 0.00.
- The spend snapshot reported `capped=true` and `policy=refuse`. The exact cause has not yet been established.
- The metrics snapshot is evidence of the reported state at that time, not proof of successful production alert delivery.

**Alert status:** Alert evaluation and history mechanisms have been implemented and tested locally and with disposable PostgreSQL. Production scheduler execution and webhook delivery have not yet been verified. A rehearsal must not be reported as a production alert.

## 4. Agent vs Manual evaluation

Evidence: [Agent vs Manual experiment](docs/manual-vs-agent.md).

The documented local browser verification covers one Agent request and one Manual request:
- Manual: 131 seconds.
- Agent: 199 seconds.

These are single local observations, not a statistically meaningful comparison.

The required 10-request production experiment remains incomplete. A production Agent attempt was rejected with `SPEND_CAP` before any model/tool call and is not counted as a successful trial. Therefore, no production Agent-vs-Manual performance conclusion is claimed.

## 5. Incident postmortem

Evidence: [ODS-07 — Observability Integration Test Race Condition](docs/postmortem/ODS-07.md).

Fix commit: `75d9786ce182a7dc845b44395c181ce6c76d71ba`.

The fix is included in the deployed `main` history.

## 6. AI development log

See [AI-LOG.md](AI-LOG.md) for implementation decisions, verification results, rejected approaches, and measured model cost.

## 7. Scope and limitations

See [PA5_SCOPE_MATRIX.md](PA5_SCOPE_MATRIX.md) for the implementation and verification status of the PA5 product scope.

Features or experiments without sufficient evidence are not claimed as completed. Any officially approved scope reduction must be linked to its decision record.

## 8. Walkthrough recording

**Recording link:** Not available at submission time.

The final walkthrough recording has not been provided and is not claimed as completed.
