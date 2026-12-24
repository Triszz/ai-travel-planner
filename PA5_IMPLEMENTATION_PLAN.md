# PA#5 Implementation Plan

Phase 1 deliverable. Audit, verification and design only: no product feature was implemented, no
source file changed. Companion document: `PA5_SCOPE_MATRIX.md`.

Repository: `D:/Advanced_Web_Application_Development/ai-travel-planner`
Audit date: 2026-12-17 (PA#5 due 2026-12-24 22:00; marking window 2026-12-25 → 2026-12-31).

---

## 1. Git safety report

Read-only Git commands only (`git branch`, `git rev-parse`, `git tag`, `git status`, `git diff`).
**No Git mutation was performed**: nothing staged, committed, pushed, checked out, reset,
rebased or tagged.

| Item | Value |
|---|---|
| Current branch | `main` (the session snapshot showed `feat/pa4-eval-ci-gate`; the live state is `main`) |
| HEAD | `30b562773a1ba954a5ba045b5c88229b35208f63` |
| Tags | `pa2`, `pa3`, `pa4` present. **`pa5` does not exist** |
| Staged changes | none (`git diff --cached --stat` empty) |
| Unstaged changes | 3 files, 356 deletions, 0 insertions |
| Untracked | course PDFs, PA4 helper docs, new integration/e2e specs, `atp-data-export/` |

### Working-tree inventory

| Path | Status | Type | Preserve? | Conflicts with Phase 1? |
|---|---|---|---|---|
| `M7_CLI_EVAL_REPORT.md` | ` D` | unstaged deletion | **Yes** — a PA#4 report; deletion may be accidental | No (Phase 1 writes only new files) |
| `PA4_CI_EVAL_GATE_REPORT.md` | ` D` | unstaged deletion | **Yes** | No |
| `docs/red-team/README.md` | ` D` | unstaged deletion | **Yes** | No |
| `AI-Travel-Planner-final-project-brief.pdf` | `??` | untracked | Yes (source material) | No |
| `Final project — milestones…pdf` | `??` | untracked | Yes | No |
| `PA#5 rubric — Final build and operations (23KTPM1).pdf` | `??` | untracked | Yes (PA#5 authority) | No |
| `CSC13114 Security — 23KTPM1 - Session 06.html` | `??` | untracked | Yes (course material) | No |
| `apps/api/test/groups/prisma-fresh-read.integration-spec.ts` | `??` | untracked test | **Yes** — tests the suite runs | No |
| `apps/api/test/places/import-idempotency.integration-spec.ts` | `??` | untracked test | **Yes** | No |
| `apps/api/test/plans/plan-persistence.integration-spec.ts` | `??` | untracked test | **Yes** | No |
| `apps/api/test/plans/save-path.integration-spec.ts` | `??` | untracked test | **Yes** | No |
| `apps/api/test/plans/save-trip-context.e2e-spec.ts` | `??` | untracked test | **Yes** | No |
| `atp-data-export/` | `??` | untracked data | Possibly obsolete (see `docs/DECISIONS.md`: the 3 Dec export lacks `checked_at`) | No |
| `docs/red-team/23127059-23127341-23127378.md` | `??` | untracked red-team report | **Yes** — PA#4 deliverable | No |
| `PA5_SCOPE_MATRIX.md`, `PA5_IMPLEMENTATION_PLAN.md` | new | Phase 1 output | — | These are the deliverables |

### Risk notes

- The three unstaged **deletions** are the main risk: they remove PA#4 evidence files from the
  working tree. They were not restored, deleted or staged. Someone must decide deliberately
  whether those deletions are intended before the `pa5` commit.
- Several untracked test files are executed by the suite (see §3). If they are not committed, the
  `pa5` submission loses the tests that currently prove parts of the Save path. They must be
  committed in the PA#5 work.
- Untracked course PDFs are large binaries and probably should stay untracked.

### Untracked or dangerous configuration

`.gitignore` covers `.env`, `.env.*`, `deploy.env`, `apps/api/logs/`, build output and IDE files.
**`ACCESS.md` is not listed in `.gitignore`**, which the PA#5 rubric requires ("ACCESS.md, in the
zip but never committed (list it in .gitignore)"). It does not exist yet, so nothing has leaked,
but adding it to `.gitignore` is a P0 item before it is created.

---

## 2. Current architecture summary

- **Monorepo** (npm workspaces): `apps/api` (NestJS, TypeScript strict, Prisma + PostgreSQL),
  `apps/web` (Next.js App Router, server actions), `apps/ai-agent` (Python, placeholder until
  PA#3). `travel-eval/` holds the eval tooling and dev set.
- **API modules**: `agent`, `auth`, `cli`, `common`, `database`, `generated`, `groups`, `places`,
  `plans`. There is **no `users` module**.
- **Persistence**: `apps/api/prisma/schema.prisma` has exactly ten models: `Place`,
  `PlaceOpeningPeriod`, `MenuItem`, `User`, `Group`, `GroupMember`, `GroupInvite`, `Plan`,
  `PlanRevision`, `Publication`. There is no model for check-ins, reviews, posts, companion
  matching or problem reports.
- **Auth**: `POST /auth/register`, `POST /auth/login`, JWT RS256, `AuthenticationGuard` on
  protected controllers, identity derived from the token (`callerId(request)`), never the body.
- **Agent**: `apps/api/src/agent/loop/agent-loop.ts` with `AGENT_LIMITS = { repairRounds: 2,
  toolCalls: 12, timeoutMs: 90_000 }` (L35–39). Seven tools; model output is schema-checked, then
  business-validated by the backend validator.
- **Plans**: `plans.controller.ts` serves draft create/read/patch and Save with mandatory
  `If-Match`, strong ETags, and a publication boundary.
- **Web routes**: `groups`, `groups/join`, `groups/new`, `groups/[groupId]`, `login`, `places`,
  `places/[placeId]`, `plan/[planId]`, `plan/[planId]/candidates`, `plan/[planId]/review`,
  `register`. No manual-mode, profile, posts, companions or report routes.
- **Observability**: a single JSONL run log (`run-log.ts`, `run-log.sink.ts`) with no spans,
  metrics, dashboard, SLO or alert.

---

## 3. Core-flow verification results

### What was executed in this phase

Command: `npm test` from the repository root (also `npm run typecheck`, `npm run lint`,
`npm run format:check`, all exit 0).

```
Test Files  79 passed (79)
     Tests  1099 passed (1099)
  Duration  5.18s          <- apps/web
Test Files  18 passed (18)
     Tests  467 passed (467)
  Duration  11.55s         <- apps/api
```

**1566 tests in 97 files pass.** No test failed. This is a local, in-memory/fixture run; it is not
proof that a flow works on the deployment.

### Evidence table

| Test ID | Requirement | Preconditions | Steps / input | Expected result | Actual result | Pass/Fail/Not Verified | Evidence |
|---|---|---|---|---|---|---|---|
| CF-01 | Suite is green at HEAD | Clean install, `main` @ `30b5627` | `npm test` | All tests pass | 1099 + 467 passed | **Pass** | Command output above |
| CF-02 | Static checks | — | `npm run typecheck`, `lint`, `format:check` | Exit 0 | Exit 0 | **Pass** | Command output |
| CF-03 | Unauthenticated Save refused | HTTP test app | Save without bearer token | 401 | 401 | **Pass** | `apps/api/test/plans/save-auth.e2e-spec.ts` AUTH-001…AUTH-004 |
| CF-04 | Non-member cannot Save | Group with owner | Another active member saves the owner's plan | Refused | Rejected | **Pass** | `save-authorization.e2e-spec.ts` AUTHZ-002 |
| CF-05 | Foreign plan is hidden | Two groups | Member of group B reads group A's plan | Same 404 as unknown plan | Uniform 404 | **Pass** | AUTHZ-005; `draft-lifecycle.e2e-spec.ts` D-06, D-07, D-21 |
| CF-06 | Identity from session | Body with `userId`/`caller` | Set a cap with a forged body user | No effect | No effect | **Pass** | `caps.e2e-spec.ts` CAP-09, CAP-09b; D-05 |
| CF-07 | Only own cap | Two members | Member changes another's cap | 403 | 403 | **Pass** | `caps.e2e-spec.ts` CAP-10, CAP-11 |
| CF-08 | Group total / lowest cap / individual amount enforced | Fixtures | Plan over total / over the lowest cap / over an amount | Rejected with the right violation | `OVER_TOTAL`, `OVER_CAP`, `OVER_AMOUNT` | **Pass** | `plan-rules.spec.ts` RP-22, RP-23, RP-24, RP-25 |
| CF-09 | Budget cannot be raised by the client | Request body | Raise group budget or member cap in the body | Ignored | Ignored | **Pass** | `planning-runs.e2e-spec.ts` EP-12, EP-13 |
| CF-10 | Save waits for confirmation 1 | Draft with places never confirmed | Save | `409 PLACES_NOT_CONFIRMED` | Rejected | **Pass** | `draft-lifecycle.e2e-spec.ts` G-01, G-02 |
| CF-11 | Nothing reaches the group before Save | Group with a second member | Second member reads before Save; after Save | 404 before, visible after | As expected | **Pass** | D-19, D-20; `save-path.integration-spec.ts` SPI-02 |
| CF-12 | Save validates the edited revision | Edited draft | Save the edited schedule | The edited revision is validated | As expected | **Pass** | D-22; M6-SAVE-REV |
| CF-13 | Repeated Save is idempotent | Idempotency-Key | Replay the same request | Original response replayed, no duplicate | Replayed | **Pass** | `save-publication.e2e-spec.ts` IDEM-001, IDEM-002 |
| CF-14 | Stale write is refused | Current ETag | PATCH with an old ETag | 412 naming the current ETag | 412 | **Pass** | D-11, D-12; M6-SAVE-STALE |
| CF-15 | Every edit makes a new revision | Draft | Edit twice | New revision and ETag each time | As expected | **Pass** | D-14 |
| CF-16 | V1 unknown place / item | Seeded places | Save with an unknown place / item | Rejected, nothing published | Rejected | **Pass** | M6-SAVE-V1, V1b; SPI-04 |
| CF-17 | V2 opening hours | Opening periods | Stop outside hours; place with no hours; overnight cases | Rejected / accepted correctly | As expected | **Pass** | M6-SAVE-V2, V2b, V2c, V2d |
| CF-18 | V3 travel time | Travel matrix | Gap shorter than the motorbike time | Rejected | Rejected | **Pass** | M6-SAVE-V3 |
| CF-19 | V5 rain | Forecast fixtures | Outdoor stop >60% rain; outside the window; missing rain | Rejected / not published as checked | As expected | **Pass** | M6-SAVE-V5, V5b, V5c, V5d |
| CF-20 | One cost calculator | — | Compare the validator and the agent cost tool | Same code path | Shared | **Pass** | `save-path.integration-spec.ts` SPI-6-01 |
| CF-21 | Limits 2 / 12 / 90 s exist in code | Source | Read `AGENT_LIMITS` | 2, 12, 90000 | 2, 12, 90000 | **Pass** | `agent-loop.ts` L35–39, `timeoutMs` used at L304, L396 |
| CF-22 | Two accounts edit one schedule | Two accounts | A and B both edit the same draft | Both can edit, neither silently loses a change | **B cannot edit at all** | **Not Verified** | D-13: "a non-owner cannot edit the draft" |

### Present and passing

All of the above except CF-22. Notably the Save boundary, the validator's five rules, the
authorization model and idempotency are covered by executed tests.

### Present and failing

**None.** No test in the suite fails.

### Newly executed during this phase

Only the whole suite (CF-01) and the three static checks (CF-02). I wrote no new tests, because
this phase may not modify the test suite.

### Still to be written

- A real two-account collaborative-editing test (CF-22).
- A public-holiday planning test (S5).
- Deployment-level smoke tests for criterion 1 and criterion 2.

### Could not be executed safely

- Anything against the live deployment (no deployment URL is recorded in the repo, and Phase 1
  must not touch production).
- Database-backed integration tests that need a seeded PostgreSQL instance (not run here; the
  green suite is the in-memory/fixture configuration).

---

## 4. Validator rule-to-test mapping

| Rule | Meaning | Implementation | Tests (executed) |
|---|---|---|---|
| V1 | Every place and item exists | `plan-rules.ts` place/item checks | M6-SAVE-V1, V1b; SPI-04 |
| V2 | Every stop within opening hours | opening-period logic | M6-SAVE-V2, V2b, V2c, V2d |
| V3 | Motorbike time fits each gap | travel matrix | M6-SAVE-V3 |
| V4 | Each amount, lowest group cap, group total | `budget-calculator.ts` | RP-22, RP-23, RP-24, RP-25 |
| V5 | No outdoor stop above 60% rain in the 7-day forecast | `weather.ts` | M6-SAVE-V5, V5b, V5c, V5d |

Also verified: the model output is schema-checked before the validator (RP-41 returns `SCHEMA`
alone, never with a business violation); the validator runs in the backend; it re-runs on the
user-edited revision at Save (D-22, M6-SAVE-REV); and refusals name the violated rule
(`OVER_TOTAL`, `OVER_CAP`, `OVER_AMOUNT`, `PLACES_NOT_CONFIRMED`).

Limits: 2 repair rounds, 12 tool calls, 90 seconds are present in code and covered by the
agent-loop unit tests.

---

## 5. Two-account editing

### What exists

- `If-Match` is **mandatory** (`PRECONDITION_REQUIRED` when absent), only a strong ETag is
  accepted, and a stale ETag gets **412** with the current ETag in the response.
- Each edit creates a new `PlanRevision` with a new ETag.
- The frontend re-reads the ETag from the backend and reports a conflict instead of overwriting
  (`apps/web/app/plan/actions.ts` invariants 1–4, L363–L472), and shows `PLAN_REVISION_CONFLICT`
  and `PLAN_STATE_CONFLICT` messages.

### What is missing

The draft is **owner-only**: `draft-lifecycle.e2e-spec.ts` D-13 asserts that a non-owner cannot
edit the draft. A second member can only read the publication after Save. So the rubric's
"two accounts edit the same schedule at once" cannot happen today.

Given the owner-only rule, silent data loss between two accounts is prevented by *preventing the
second writer*, which the rubric does not count as "editing together".

### Reproducible test design (to run once a shared-edit path exists)

1. Group with members A and B; A creates and confirms a draft.
2. A and B both `GET /api/v1/plans/:planId` → the same ETag `E0`.
3. A changes field X → `PATCH` with `If-Match: E0` → 200, new ETag `E1`.
4. B changes field Y → `PATCH` with the stale `If-Match: E0`.
5. **Expected:** 412 with `E1`, B's change not applied, B sees a conflict message and can reload. **Fail:** 200 and A's change X is gone.
6. Recovery: B reloads `E1`, re-applies Y, saves with `E1` → both X and Y present.
7. Repeat with **both editing the same field** Z: the loser must be told, never lose silently.
8. Final check of the persisted revision and publication.

Acceptance is not "a 409/412 was returned": it is that **no change is silently lost and the
conflict has a usable recovery path**. Result in this phase: `NOT VERIFIED`.

---

## 6. Manual mode architecture (design only, no implementation)

### Shared (must not be duplicated)

| Concern | Existing code to reuse |
|---|---|
| Place data | `apps/api/src/places` repositories (same dataset) |
| Menu/items | place detail with `menuItems` |
| Cost | `apps/api/src/plans/domain/budget-calculator.ts` (same `calculateBudget`) |
| Validator | `DefaultPlanValidator` behind the `PlanRuleSources` port, same V1–V5 |
| Schedule format | the canonical draft JSON (`days[].stops[]` with `selectedItems`) |
| Save/publication | `POST /api/v1/plans/:planId/save` with `If-Match` + `Idempotency-Key` |

### Where manual branches from agent

Only at **schedule production**. The agent (`planning-runs`) produces a draft from a model; manual
produces the same draft from user choices. Everything downstream (confirmations, PATCH revisions,
validator, Save) is identical.

### Proposed flow

1. `POST /api/v1/plans` creates a draft (already exists) with a new `mode: 'manual' | 'agent'` marker.
2. The user searches places (`/places`), adds them to the draft's candidate set.
3. The user orders stops (drag and drop) and picks menu items.
4. Cost is previewed by the backend (`GET /plans/:id` already returns a cost preview, D-09).
5. The review screen shows the schedule and per-person spending.
6. Save runs the same backend validator; failures render the named rule next to the stop.

### Explicit answers

- **Shared data structures**: the canonical draft/revision schema; no second schedule type.
- **Backend services reused**: place repository, budget calculator, `DefaultPlanValidator`, plan draft service, Save/publication service.
- **Where it branches**: one `mode` discriminator on plan creation, and a manual candidate-selection endpoint. No second validator, no second cost function.
- **Same canonical format**: manual writes the same draft JSON through the same `PATCH`.
- **Same validator call**: both go through Save, which validates the exact revision. A "check my schedule" preview can reuse the validator read-only.
- **Error display**: the Save response already names the rule; map it to the offending stop index in the review UI.
- **Event recording**: `request_opened`, `save_attempted`, `save_succeeded` carry `mode`, `run_id` (null for manual), `request_id`, `plan_id`.
- **Counting user edits**: each successful `PATCH` revision (revision number minus 1) is one edit; manual mode can count drag/drop/remove actions client-side but the authoritative count is the revision delta.
- **Distinguishing agent vs manual**: the `mode` field on the plan plus a `mode` label on every event; behaviour stays in shared code.

### Likely files

`apps/api/prisma/schema.prisma` (mode column, migration), `apps/api/src/plans/*`,
`apps/web/app/plan/[planId]/*` (a manual builder route), `apps/api/test/plans/*`.

### Tests and acceptance

- A manual schedule that violates V1–V5 is refused at Save with the same reasons as the agent.
- The same schedule built either way produces the same cost from `calculateBudget`.
- A two-account manual edit gets the same conflict behaviour as the agent path.

### Risks

Schema migration on a shared database; UI drag-and-drop complexity; keeping the manual path from drifting into a second validator.

### Phase 3.0: what was actually built (the smallest correct path)

The design above proposed a `mode` discriminator and a manual candidate-selection endpoint. Inspection
showed neither is needed for the core flow: `POST /plans` already accepts any hand-built schedule, and
`PATCH` already replaces it. A discriminator would have added a migration and a second code path
without changing any decision the backend makes. It was therefore **not** added.

- **Web**: `apps/web/app/plan/manual/page.tsx` (the planner, linked from `/plan`),
  `components/travel/manual-planner.tsx` (client: pick places, arrange stops per day, edit times,
  choose menu items and their payer, reorder, remove, live structural feedback, price preview) and
  `app/plan/manual/actions.ts` (`startManualPlan`, which stores the schedule as a private draft and
  redirects to the existing review page).
- **Shared logic**: `apps/web/lib/manual-mode.ts` (pure helpers, tested by MM-01..14) builds the
  canonical schedule and mirrors only the *structural* rules of `parseSchedule`. It contains no
  business rule and no pricing.
- **Backend**: no new endpoint. `apps/api/test/plans/manual-mode.e2e-spec.ts` (MM-E2E-01..08) proves
  that a hand-built schedule saves when valid, is refused at Save when the shared validator rejects
  it, cannot skip confirmation or the ETag, is idempotent, enforces auth and ownership, and
  invokes no model.
- **Save boundary**: unchanged. `/plan/[planId]/review` performs Save with its confirmation,
  revalidation, idempotency key and conflict handling.

**Remaining for Manual Mode**: no read-only validate endpoint, so the pre-Save feedback is structural
(the validator's verdict arrives at Save); no drag-and-drop (explicit move buttons instead); the
manual flow has not been exercised on the deployment; and `mode` is still `agent` in telemetry.

---

## 7. Observability and event-tracking architecture (design only, no implementation)

### Current state

One JSONL line per run: `runId`, `requestId`, `userId`, `groupId`, `model`, `status`,
`limitReached`, `toolCalls[{name, ok}]`, `repairRounds`, `durationMs` (`run-log.ts` L76–91).
No per-tool durations, no model token/cost, no validator span, no Save/publication events, no
metrics, dashboard, SLO or alert.

### 7.1 Event schema

```json
{
  "timestamp": "2026-12-17T16:20:31.412Z",
  "level": "info",
  "service": "api",
  "event_name": "tool_call_completed",
  "run_id": "r-...",
  "request_id": "req-...",
  "plan_id": "p-..." ,
  "user_id": "u-...",
  "mode": "agent",
  "duration_ms": 214,
  "status": "ok",
  "error_code": null,
  "attributes": { "tool": "search_places", "structure_valid": true }
}
```

Never logged: keys, tokens, passwords, member names, emails, raw prompts or private user data.
This preserves brief §3 (only places and interests reach a model). The existing `run-log.ts`
already follows this by construction and should remain the single place that decides what is logged.

### 7.2 Trace structure

One trace per planning run, keyed by `run_id`, with these spans (a log line is not a span):

- `request.opened` (root)
- `tool.<name>` for each of the ≤12 tool calls: name, duration, structure-valid flag, status
- `model.call` for each model call: actual model id, prompt/completion tokens, cost
- `repair.round` for each of the ≤2 rounds
- `cost.computed`
- `validator.backend` (final run at Save)
- `user.edit` (each revision)
- `save.attempt` / `save.result`
- `publication.created`

### 7.3 Metrics mapping

| Metric | Source | Status |
|---|---|---|
| Plans per hour | count of `request.opened` / `publication.created` | needs event emission |
| Plan time p50/p90 | `duration_ms` of the run root span | derivable from run log today, but only per run |
| Share of tool calls with correct structure | `structure_valid` per tool span | **needs new instrumentation** |
| Repair rounds | `repairRounds` | available in the run log |
| Violations blocked | validator span result | **new** |
| Runs stopped by the 12-call limit | `limitReached == "TOOL_CALLS"` | available |
| Runs stopped by the 90-second limit | `limitReached == "TIMEOUT"` | available |
| Model errors and timeouts | model span status | **new** |
| Model spend against the cap | tokens × price per model span | **new** |

### 7.4 SLO and alert

- **SLO:** 90% of planning runs return a draft within 60 seconds, measured over a rolling 7-day window.
- **Source:** the run root span duration, aggregated to a p90.
- **Alert:** p90 > 60 s for 10 minutes, or the share of failed runs > 5%.
- **Evidence needed to score the rubric:** an alert notification or alert history entry whose timestamp matches a log line. **This has not fired and is not claimed.**
- **Safe way to test later:** on staging, lower the alert threshold or inject a slow fake model in a test run, confirm the alert fires, then restore the threshold. Never do this against production.

### 7.5 Agent vs Manual experiment support

Emit, per request: `request_opened` (with `mode`, `request_id`, `run_id`), `validator.violation`
(each blocked violation), `user.edit` (each edit), `save_attempted`, `save_succeeded`. Then
**time = save_succeeded.timestamp − request_opened.timestamp**, computed from events, never a
stopwatch. Alternating the mode order across the ten requests keeps the sequence comparable, and a
`sequence_id` ties both runs of one request together.

---

## 8. Feature gap inventory

| Scope part | Feature | Status | Gap |
|---|---|---|---|
| S3 Your places | F2 | WORKING — VERIFIED locally | All four done: want-to-go, check-in, visit map, check-in-gated reviews; deployment walkthrough pending |
| S8 Report a problem | F9 | PARTIAL | Report model, endpoint, four categories, list, place link, run correlation and a reporter-safe run log done (Stage 2.6 + run-log fix); no deployment walkthrough |
| S9 Posts | F10 | MISSING | Post/Like/Comment models, admin approval, business role, UI |
| S10 Companions | F10 | MISSING | Opt-in, match score, block/report, UI |
| S6 Manual mode | F7 | MISSING | The whole mode |
| S1 Places | F1 | PARTIAL | Map on the detail page |
| S2 Accounts | F2 | DONE | Interests profile: `GET`/`PATCH /me/profile` + `/profile` screen |
| S5 Weather/holidays | F4 | PARTIAL | Holiday-aware behaviour and test |
| S7 Editing together | F8 | PARTIAL | Non-owner editing path and a real two-account test |
| S4 Groups/caps | F3 | WORKING — VERIFIED | Deployment re-check |
| X1 Deployment | criterion 1 | PARTIAL | Version endpoint, `pa5` tag, go-back procedure |
| X2 Observability | F9, criterion 3 | PARTIAL | Spans, metrics, dashboard, SLO, alert |
| X3 Manual vs agent | criterion 4 | MISSING | Depends on S6 + X2 |
| X4 Post-mortem | criterion 5 | MISSING | Pick a real incident, write it up |
| X5 Documents | criteria 1/2 | MISSING | PA5.md, ACCESS.md (+ .gitignore), recording |

---

## 9. Dependencies between features

- Observability (X2) must come **early**: criteria 3, 4 and 5 all consume its events. Manual mode
  and the post-mortem cannot be evidenced without it.
- Manual mode (S6) depends on the shared validator and cost code, which already exist.
- Agent-vs-manual comparison (X3) depends on S6 **and** X2.
- Post-mortem (X4) depends on evidence from logs and commits, so it follows X2.
- Posts (S9) and companions (S10) are independent of the plan flow but share the user/role model;
  the business/admin roles in S9 overlap with criterion 1's required accounts.
- Your places (S3) should land before posts, because check-in and reviews are the same kind of
  Place↔User relation.

---

## 10. Prioritized implementation backlog

Effort is relative size (S/M/L) with an assumption: one engineer, existing patterns reused. No
false precision.

### P0 — fixed rules, security, data integrity, instrumentation foundations

| # | Item | Status | User-visible outcome | Backend | Frontend | Tests | Depends on | Effort | Risk | Definition of Done |
|---|---|---|---|---|---|---|---|---|---|---|
| P0-1 | Event schema + trace spans + run correlation | PARTIAL | A run can be followed by one id end to end | Extend `run-log.ts` with spans; emit tool/model/repair/validator events | none | Unit tests for span shape and redaction | — | M | Medium: must not log secrets or prompts | Every tool call, model call and repair round is a span with duration; a redaction test proves no key/name/email is logged |
| P0-2 | Metrics + dashboard | MISSING | Dashboard with the nine required metrics | Aggregate the events; expose a metrics endpoint | Dashboard page | Metric computation tests | P0-1 | M | Medium | All nine metrics visible; model spend against the cap |
| P0-3 | SLO + alert that has fired | MISSING | An alert entry timed against the logs | Threshold evaluation + history | Alert history page | Staging rehearsal | P0-2 | S | High (rubric needs real firing) | Alert fires once with a timestamp matching a log line, documented in PA5.md |
| P0-4 | Version endpoint / commit in the footer + deploy/rollback docs | MISSING | The site shows the `pa5` commit | `/version` returning the commit | Footer | Smoke test | — | S | Low | The deployment shows the `pa5` hash and PA5.md documents deploy and rollback |
| P0-5 | `ACCESS.md` in `.gitignore` before it is created | MISSING | No credential leak | — | — | `git check-ignore ACCESS.md` | — | XS | High if forgotten | `git check-ignore` prints the path |
| P0-6 | Commit the untracked tests and decide on the three deleted reports | PARTIAL | The `pa5` commit contains its tests | — | — | Suite still green | Team decision | XS | Medium: deletions may be accidental | Tests committed; deletions either restored or committed deliberately |
| P0-7 | Authorized shared editing for group members + two-account test | PARTIAL | Two accounts can edit one schedule without silent loss | Relax owner-only edit to authorized group members with If-Match | Conflict UI + reload/merge | The test in §5 | P0-1 for edit events | M | High: correctness | The §5 procedure passes: no silent loss, recovery works |

### P1 — required PA#5 scope with the biggest scoring impact

| # | Item | Status | Outcome | Effort | Risk | DoD |
|---|---|---|---|---|---|---|
| P1-1 | Manual mode (S6/F7) reusing the validator and cost code | MISSING | Build a schedule manually with the same data and validator | L | Medium | §6 acceptance tests pass; no second validator or cost function |
| P1-2 | Your places (S3/F2): want-to-go, check-in, visit map, review after check-in only | DONE locally | All four, and a review without check-in is refused | L | Medium | `SavedPlace`, `CheckIn` and `PlaceReview` tables, API + UI; unit, E2E, PostgreSQL and browser evidence including a refused review without a check-in (P2). Deployment check pending |
| P1-3 | Problem reports linked to the run log (S8/F9) | PARTIAL | A reported stop appears in the list linked to its run | M | Low | Report → `run_id` → safe log view, end to end. Done locally; the reporter opens `GET /problem-reports/:reportId/run-log` (ownership checked against the `PlanningRun` table, redacted read model) instead of the operator page |
| P1-4 | Interests profile (S2/F2) | DONE | The user sets interests | M | Low | `apps/api/src/profile` + `apps/web/app/profile`; the agent's `get_profile` reads them |
| P1-5 | Agent-vs-manual on 10 requests, timed from events, `docs/manual-vs-agent.md` | MISSING | The comparison document | M | Medium: depends on P1-1 + P0-1/2 | Ten requests, both modes, alternating order, raw event lines, median ratio |
| P1-6 | Post-mortem of a real incident | MISSING | `docs/postmortem/<date>-<slug>.md` | M | Medium: needs real evidence | All seven sections with evidence-linked timeline |

### P2 — remaining scope and lower-risk polish

| # | Item | Status | Outcome | Effort | Risk | DoD |
|---|---|---|---|---|---|---|
| P2-1 | Posts (S9/F10): moments, business promotions with admin approval, likes, comments | MISSING | All five behaviours | L | Medium | P3 rule holds: a promotion is invisible until approved and never reaches the agent |
| P2-2 | Travel companions (S10/F10) | MISSING | Opt-in, match score, block, report | L | Medium | Only opted-in users are matched |
| P2-3 | Map on the place detail page (S1) | PARTIAL | A map on the detail page | S | Low | Visible on the deployment |
| P2-4 | Holiday-aware planning + test (S5) | PARTIAL | A holiday request changes the plan | M | Medium | A holiday test |
| P2-5 | PA5.md + walkthrough recording | MISSING | Submission documents | M | Low | PA5.md has every link the rubric asks for |

---

## 11. Acceptance criteria and tests per backlog item

Each item's DoD in §10 is its acceptance criterion, and each names the test that proves it:

- P0-1: a span-shape unit test plus a redaction test.
- P0-2/P0-3: metric computation tests and one recorded alert firing.
- P0-7: the eight-step two-account procedure in §5.
- P1-1: parity tests (same validator, same cost) plus a refused invalid manual schedule.
- P1-2: a refused review without a check-in, an accepted one after it.
- P1-3: a report resolves to a run log line.
- P1-5: the ten-request table with event-derived times.

---

## 12. Files and modules likely to change

- `apps/api/prisma/schema.prisma` + a new migration (mode, check-in, review, post, companion, report models).
- `apps/api/src/agent/loop/run-log.ts`, `apps/api/src/agent/http/run-log.sink.ts` (spans).
- New `apps/api/src/users/` (profile), `.../reports/`, `.../posts/`, `.../companions/`.
- `apps/api/src/plans/plans.controller.ts`, `plan-draft.service.ts` (shared editing, manual mode).
- `apps/web/app/plan/[planId]/**`, `actions.ts`, plus new routes for manual mode, profile, posts, companions, reports.
- `docs/manual-vs-agent.md`, `docs/postmortem/`, `PA5.md`, `ACCESS.md` (never committed), `SELF_ASSESSMENT_REPORT.md`, `AI-LOG.md`.

`docs/contract/` and `.github/workflows/` also change for new endpoints and checks, but per
`AGENTS.md` those need the team's approval first.

---

## 13. Risks, unknowns and decisions needed from the team

1. **Time:** PA#5 is due 2026-12-24, seven days after this audit, during exams. Four missing scope parts plus manual mode plus observability is a large body of work; the team must decide what is achievable and be honest in SELF_ASSESSMENT_REPORT.md.
2. **No official cut decision is available locally.** Every part is in scope until one is produced. Someone must check "AI Travel Planner — questions for the product owners" (external) and record the links.
3. **Editing together may require a design change**: the current owner-only rule conflicts with the rubric. That is a product decision, not just code.
4. **Alert evidence** requires a genuinely fired alert; it must be rehearsed on staging.
5. **Working tree hygiene**: three unstaged deletions and several untracked tests must be resolved before the `pa5` commit.
6. **Post-mortem**: the team must choose a real incident and keep its evidence (logs, commits, CI runs).
7. **Deployment**: no deployment URL is recorded in the repository; ACCESS.md and PA5.md must document the public URL, version endpoint and rollback.
8. **Scale of data changes**: new Prisma models mean migrations on a shared database, which the project rules restrict (`Never run prisma migrate reset or db push on a shared database`).
