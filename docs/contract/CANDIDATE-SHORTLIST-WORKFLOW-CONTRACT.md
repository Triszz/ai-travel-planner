# Candidate Shortlist → Schedule workflow contract (C1)

- **Contract status:** Frozen engineering contract for C2+; contains explicit open product decisions (§10)
- **API version:** v1
- **Base path:** `/api/v1`
- **Purpose:** Define the additive two-stage Agent workflow that satisfies brief §3 step 3, PA#6 F5/H1, and the two confirmations, without weakening or waiving any fixed requirement. This contract is documentation only; nothing here is implemented.
- **Relationship to other contracts:** This document owns the shortlist workflow, its state machine, idempotency, and shared Agent budget. `POST-planning-runs-contract.md` remains authoritative for legacy `POST /planning-runs`. `POST-plans-planId-save-contract.md` and `GET-PATCH-plans-planId-draft-sharing-contract.md` remain authoritative for Plan drafts, ETag, editing, and Save. `agent-tools-contract.md` remains authoritative for the seven internal tools.

---

## 1. Scope, fixed requirements, and invariants

**[FIXED REQUIREMENT]** Sources: `AI-Travel-Planner-final-project-brief.pdf` §3 (lines 48–62), failure table (lines 103–110), and §8 (lines 250–257); `PA#6 rubric — Final demo and individual oral (23KTPM1).pdf` F5 (line 180), main flow (line 370), R3 (line 304), H1 (line 328); `docs/DECISIONS.md` D2, D4, G1, M5-A/B/C.

1. **Two distinct confirmations remain mandatory** in both backend and screens:
   - **Confirmation 1:** the user removes/pins candidates and confirms the candidate set (this contract, §6.4).
   - **Confirmation 2:** the user reviews the generated schedule and spending, may edit it by hand, and presses Save (`POST-plans-planId-save-contract.md`).
2. **Stage 1** creates a persisted shortlist of **8–12 eligible, grounded candidates**; every candidate is a real `placeId` returned by the internal tools and satisfies `isEligiblePlace` (`agent-tools-contract.md` §4.2) at generation time.
3. The model proposes **one integer score 0–10 and one-sentence reasoning per active member per candidate**, based only on real tool-returned data (§7).
4. The user can **remove and pin** candidates before Confirmation 1 (§7 of the API companion; pin semantics are an **OPEN PRODUCT DECISION**, §10).
5. **H1:** no `Schedule` may be constructed, returned, or persisted for the shortlist workflow before the shortlist is confirmed (§4).
6. **Stage 2** constructs the `Schedule` only after Confirmation 1, using the shared Agent budget (§8).
7. Final review/edit (`PATCH /plans/:planId`) and Save (`POST /plans/:planId/save`) remain separate and preserve the existing `Plan` → `PlanRevision` → `Publication` lifecycle.
8. **The backend Save validator remains authoritative** (`DefaultPlanValidator` on the exact `If-Match` revision). Stage 2's internal validation never replaces Save validation.
9. **No schedule or publication is visible to other group members before successful Save.** Shortlists are owner-private; drafts remain private by default with M5-B Option B explicit grants (`GET-PATCH-plans-planId-draft-sharing-contract.md`).
10. **Legacy Manual mode, legacy `POST /planning-runs`, CLI, and `travel-eval/eval.mjs` are preserved** unless a later approved task explicitly changes them (§3).

All errors are RFC 9457 problem details (`application/problem+json`), with stable `urn:ai-travel-planner:problems:<type>` types from the global exception filter (`apps/api/src/common/http/problem-details-response.ts:13-28`). Identity, ownership, group, scores, reasoning, confirmation metadata, and budget state always come from the server; unknown body fields are rejected with `400 unknown-field`.

---

## 2. Legacy compatibility

**[ENGINEERING DECISION]**
- `POST /api/v1/planning-runs` is **unchanged**: it still executes the single-stage loop and returns `PlanningRunView.draft` synchronously, with `runId`, `status`, `draft`, `warnings`, `limitReached`, `toolCalls`, `repairRounds`, `validated`. It persists only a `PlanningRun` ownership row (`apps/api/src/agent/http/planning-run.service.ts:166-183`, `apps/api/src/planning-runs/prisma-planning-run.repository.ts:21-53`). All 20 tests in `apps/api/test/agent/planning-runs.e2e-spec.ts` remain valid unchanged.
- Existing `PlanningRun` rows have no `CandidateShortlist` row → every shortlist route answers the appropriate `404` (`shortlist-not-found` / uniform `shortlist-not-found`, owner-scoped). Existing `Plan`, `PlanRevision`, and `Publication` rows are unaffected.
- `apps/web/app/plan/actions.ts`, `apps/web/app/plan/manual/actions.ts`, manual mode, and the E2E suites for drafts/Save continue using the legacy endpoints unchanged until a later approved frontend task opts into the shortlist endpoints.
- `apps/api/src/cli/agent-run.cli.ts` remains offline file-only (`plans.jsonl`, `tool-log.jsonl`, `run-summary.json`; no DB, no HTTP), and `travel-eval/eval.mjs` BAR (`maxToolCalls: 12`, `maxSeconds: 90`, `p90SecondsBelow: 60`; lines 17–25, 386–401, 418–443, 609–667) remains untouched.
- **Honest limitation:** the legacy Agent path returns a `Schedule` draft before any shortlist confirmation and therefore **does NOT satisfy H1**. `PA4.md:497-499` documents this gap; this contract does not claim otherwise. H1 is enforced only for runs created through the new shortlist workflow (§4).

---

## 3. H1 enforcement boundary

**[ENGINEERING DECISION]**

### 3.1 Why a single-route guard is insufficient
Current Schedule creation/persistence paths (verified at `apps/api/src/plans/plans.controller.ts:93-121,150-199,388-950`; `apps/api/src/plans/plan-draft.service.ts:168-236,306-374`; `apps/api/src/plans/repositories/prisma/prisma-plan.repository.ts:162-199,243-302`):
- `POST /api/v1/planning-runs` → `PlanningRunService.run` → `AgentLoop.run` → `parseSchedule` (`agent-loop.ts:1030`) → returns an **unpersisted** `draft`.
- `POST /api/v1/plans` → `parseCreatePlanBody` (`plan-draft.request.ts:161-197`) → `PlanDraftService.create` → `PlanRepository.createWithFirstRevision` → **persisted** `PlanRevision` 1.
- `PATCH /api/v1/plans/:planId` → `parseUpdatePlanBody` → `PlanDraftService.update` → `appendRevisionIfCurrent` → **persisted** revision n+1.
- `POST /api/v1/plans/:planId/save` → publishes `PlanRevision.content` as `Publication.snapshot`; gated by `revision.revisionNumber < 2 → 409 places-not-confirmed` (`plans.controller.ts:634-644`), not by shortlist confirmation.
- CLI writes files only; no DB/HTTP.

Guarding only `POST /api/v1/planning-runs/:runId/schedule` leaves `POST /api/v1/plans` completely open: any authenticated caller can supply a full `Schedule` with no run and no shortlist. Likewise, a caller could take a legacy `/planning-runs` draft and `POST /plans` it. There is no shortlist state anywhere in `schema.prisma` or `PlanDraftService` today.

### 3.2 Authoritative invariant and enforcement layer
**Invariant (shortlist workflow):** A `Plan` created through the new workflow MUST carry a server-owned, non-null `shortlistRunId` bound to its `PlanningRun`/`CandidateShortlist`, and MUST NOT be created unless that shortlist is in `CONFIRMED` state at the time of creation.

**Narrowest non-bypassable enforcement point:** `PlanDraftService.create` (`apps/api/src/plans/plan-draft.service.ts:168-236`) together with the transactional repository insert (`createWithFirstRevision`, `prisma-plan.repository.ts:162-199`):
1. `POST /api/v1/plans` allowlists an additive optional `shortlistRunId` in `parseCreatePlanBody`, permitted **only** when `mode === 'agent'` (or together with an owned shortlist) and valid UUID. All other fields remain as today.
2. `PlanDraftService.create` loads the `CandidateShortlist` by `(shortlistRunId, ownerId = authenticated userId)` inside the same transaction that inserts `Plan` + `PlanRevision` 1. If absent → `404 shortlist-not-found`; if `status !== 'CONFIRMED'` → `409 shortlist-not-confirmed`; if group mismatch → `404 shortlist-not-found`. Only after that check does it call `createWithFirstRevision` with `shortlistRunId` persisted on `Plan`.
3. `POST /api/v1/planning-runs/:runId/schedule` **delegates to `PlanDraftService.create`** with the server-derived `shortlistRunId`, so both public paths share the exact same gate. A controller-only guard is explicitly rejected.
4. `PATCH /api/v1/plans/:planId` **cannot modify or clear `shortlistRunId`**: `parseUpdatePlanBody` keeps its `{schedule}`-only allowlist (`plan-draft.request.ts:284`; `GET-PATCH-plans-planId-draft-sharing-contract.md:56`), `PlanRepository.update` never writes binding columns (`prisma-plan.repository.ts:201-230`), and the repository/domain layer must reject any attempt to alter a non-null binding (defense in depth). No new PATCH field is introduced.
5. **Manual mode (`mode: 'manual'`) and legacy unbound Agent calls** (`shortlistRunId === null`) are unaffected: the invariant is conditional on a non-null binding. Existing `verifyPlanningRequest` behavior (`plan-draft.service.ts:253-298`) is unchanged.
6. **Documentation status:** this is a contract requirement, not an implemented guarantee. Documentation alone does not solve H1 (§12 lists the required direct API bypass tests).

---

## 4. State machine and failure recovery

**[ENGINEERING DECISION]** A single ambiguous `FAILED` state is rejected. The model is **state + stage + attempt**, where `stage` is `COLLECTION` or `SCHEDULE` and `attempt` is a monotonic integer per stage.

### 4.1 States and transitions
| State | Meaning | Command / event → next state |
|---|---|---|
| `COLLECTING` | Stage 1 (`COLLECTION`, attempt n) running | create shortlist → `COLLECTING`; success (8–12 grounded candidates) → `READY`; failure/timeout/crash-expiry → `COLLECTION_FAILED` |
| `READY` | Persisted shortlist, editable | `PATCH` remove/pin/restore with `If-Match` → `READY` (`version++`, `ordinal` unchanged); confirm → `CONFIRMED`; TTL/abandonment → `EXPIRED` |
| `CONFIRMED` | `confirmedAt`/`confirmedBy` frozen; shortlist read-only | generate schedule → `SCHEDULE_GENERATING`; no edits permitted |
| `SCHEDULE_GENERATING` | Stage 2 (`SCHEDULE`, attempt n) running | success → `SCHEDULE_GENERATED`; failure/timeout/crash-expiry → `SCHEDULE_FAILED` |
| `COLLECTION_FAILED` | Terminal for that collection attempt | retry with new attempt idempotency key → `COLLECTING` (new attempt) or `EXPIRED` |
| `SCHEDULE_FAILED` | Stage 2 failed; shortlist remains confirmed | retry with **same** `Idempotency-Key` and remaining shared budget → `SCHEDULE_GENERATING`, or new attempt key if explicitly allowed (§5); never creates a `Plan` |
| `SCHEDULE_GENERATED` | `Plan` revision 1 created and bound to `shortlistRunId` | Terminal for this shortlist |
| `EXPIRED` | Unconfirmed shortlist past TTL, or explicitly abandoned | Terminal; rows preserved for audit |

- **GET operations NEVER mutate business state.** `GET /planning-runs/:runId/shortlist` and `GET /planning-runs/:runId/schedule` are pure reads. T-A11's GET-driven `READY → DECIDING` is explicitly rejected.
- All transitions are transactional with row locking (`SELECT … FOR UPDATE` on the shortlist row) and monotonic `version`, so the `If-Match` precondition and state check are atomic.
- **Confirmation terminality:** Confirmation is terminal for that shortlist's candidate set; revocation is **NOT supported** in this contract and is an **OPEN PRODUCT DECISION** (§10). A new run is required to choose a different set. Confirmation can be repeated only as an idempotent replay with the **same** `Idempotency-Key`.
- **Retry rules:** collection retry requires a new attempt key (a failed collection has no committed candidate set); schedule retry reuses the original confirmation/generation idempotency context and remaining shared budget (§5). No attempt resets the shared budget (§8).

### 4.2 Concurrency, crash, and timeout recovery
- Concurrent shortlist edits: one `200` winner, others `412 shortlist-version-conflict` with current `ETag`; client reloads, never auto-merges.
- Concurrent confirmation: see §5. Concurrent schedule generation: see §5.
- Process crash while `COLLECTING` or `SCHEDULE_GENERATING`: ledger reservations carry a lease (§8); when the lease expires without finalization, the reservation is finalized as consumed and the stage transitions to `COLLECTION_FAILED` / `SCHEDULE_FAILED` on the next recovery sweep or next authenticated request against that run. No state is inferred from a GET.
- `EXPIRED` is terminal; a confirmed shortlist does not expire into `EXPIRED`.

---

## 5. Idempotency contract

**[ENGINEERING DECISION]** Applies to `POST .../shortlist/confirm` and `POST .../schedule`; follows `docs/DECISIONS.md` G6 and the existing Save idempotency pattern (`plans.controller.ts:408-551`).

1. **Scope and uniqueness:** `Idempotency-Key` (printable ASCII 1–128 chars, same validation as `plans.controller.ts:319-332`) is unique over `(ownerUserId, endpoint, idempotencyKey)` — *not* globally and not over `runId`, so a client retry with the same key cannot affect another run of the same user. A row is claimed with `INSERT … ON CONFLICT DO NOTHING`, then locked `FOR UPDATE` (G6).
2. **Stored record:** `scope`, `idempotencyKey`, `requestFingerprint` (JSON of method, path, `runId`, strong `If-Match`, shortlist `version`, and `attempt`), `status` (`in-progress` | `completed` | `failed-retryable`), `responseStatus`, `responseBody`, `resultRef` (`confirmed shortlist version` or generated `planId`), `createdAt`, `updatedAt`, `leaseExpiresAt`. **Persisting the response body or `resultRef` is what makes replay recoverable after a timeout or restart**; a mere "same key" flag is insufficient.
3. **Same request:** identical authenticated `userId`, endpoint, `runId`, strong `If-Match`, shortlist `version`, and attempt. Any difference reuses the key → `409 idempotency-key-reused` / `IDEMPOTENCY_KEY_REUSED`.
4. **Same-key completed replay:** return the stored `responseStatus` and `responseBody` with `Idempotency-Replayed: true`; **no new state transition and no second `Plan`**. For schedule generation, a replay after `SCHEDULE_GENERATED` returns the same `planId`.
5. **Different key after success:** confirmation → `409 shortlist-already-confirmed`; schedule generation → `409 schedule-already-generated`. Neither performs a transition.
6. **Concurrent same-key requests:** exactly one claims the row and executes; the other blocks on `FOR UPDATE` until the first commits, then replays the stored response (or receives `409 idempotency-request-in-progress` with `Retry-After: 1` if the first is still in progress past the lease).
7. **Concurrent different-key requests:** one wins the shortlist row lock; the other sees the terminal state and receives `409` as in (5).
8. **First request still running / timeout / crash:** the row remains `in-progress` with `leaseExpiresAt`. An HTTP timeout does not roll back committed state. On retry with the same key, if the `resultRef` has committed → replay stored result; if the lease expired without commit → mark attempt failed, finalize any orphan ledger reservations (§8), reset row to `failed-retryable`, and allow the retry to execute with remaining budget. A `422`/validation-denied result is recomputed, never replayed from a `failed-retryable` state (G6).

---

## 6. Proposed API contract

See `docs/contract/CANDIDATE-SHORTLIST-API.md` for the complete endpoint/operation table (request DTOs, server-owned fields, responses, ETag/`If-Match`, idempotency, transitions, RFC 9457 errors, and visibility).

---

## 7. Scoring and reasoning contract

**[ENGINEERING DECISION]** Source: brief §3 step 2 (model scores 0–10 per member with one sentence grounded in real data); `agent-tools-contract.md:191-200` (model never computes a number a check depends on); §1, §4–5.

- **Authority (hybrid):** the model proposes scores and reasoning; the backend validates structure, coverage, range, grounding, and hard eligibility **without silently replacing or clamping the model's score**. Recommendation scores are not business values (prices, caps, validator verdicts), so this does not violate `agent-tools-contract.md:5`.
- **Score type:** integer `0..10` inclusive; decimals, strings, `null`, out-of-range values are invalid. **No silent clamping or backend substitution.**
- **Coverage:** exactly one score and one reasoning statement per **active** member of the associated group (or the single requester for an individual run), keyed by server-owned member identifiers/aliases — never client-supplied. Missing member profiles (`get_profile` returns empty interests) are truthful; every active member still requires a score and reasoning.
- **Grounding:** every `placeId` must be a checked, eligible place returned by tool data (`isEligiblePlace`), and scores/reasoning must reference only tool-returned data. No invented profiles or place facts; no names/emails to the model (`agent-tools-contract.md:1,6`).
- **Client-supplied `scores`, `reasoning`, `candidateId`, `placeId`, `selection`, `pinned`, `confirmedAt`, `confirmedBy` are always rejected** (`400 unknown-field`).
- **Invalid model output** is a schema/repair violation consuming the shared tool/repair budget per `AGENT_LIMITS` and `docs/DECISIONS.md` D2; it never yields a soft-clamped shortlist.
- **One-sentence reasoning validation is an OPEN DECISION (§10).** **[PROPOSAL]** bounded non-empty string with a maximum length and a single-sentence check that does not rely on a brittle punctuation heuristic, plus explicit human/live-model quality review. No rigid punctuation rule is frozen.

---

## 8. Shared execution budget ledger (semantics before storage shape)

**[FIXED REQUIREMENT]** One logical planning run shares: ≤12 dispatched tool calls, ≤90 seconds active Agent execution, ≤2 repair rounds. Failed, timed-out, and malformed-argument dispatched calls count (`docs/DECISIONS.md` D2; `agent-loop.ts:909-910,923,945-966,970`; `registry.ts:197-280`; `eval.mjs:17-25,438-442`). Human waiting time between stages (including before confirmation) is excluded. Budgets **do not reset** between Stage 1 and Stage 2.

### 8.1 Evidence from current implementation
`apps/api/src/agent/loop/agent-loop.ts`: `AGENT_LIMITS = { repairRounds: 2, toolCalls: 12, timeoutMs: 90_000 }` (`:48-52`); `dispatchedCount` is a `run()` local (`:679`), checked at `:912-914`, incremented **before** dispatch at `:923`; `repairRounds` local (`:706`), checked `:1079`, incremented `:1096`; `startedAt`/`deadline` locals (`:667-668`), `withinDeadline` races real `setTimeout` (`:299-331`); `logged()` is the single exit path (`:709-764`) with no `try/finally` on crash. `AgentLoopOptions` (`:141-188`) has **no initial budget state or deadline injection**; `spendLedger` is a process singleton covering **model spend only** (`spend-cap.ts:159-164,247-259`). `ToolRegistry.dispatch` counts nothing. `event.ts:106` `LIMITS` is a closed enum `['REPAIR_ROUNDS','TOOL_CALLS','TIMEOUT']` that does not include `SPEND_CAP`.

### 8.2 Required ledger semantics (independent of storage shape)
A `budgetLedger Json` column **is not sufficient**: a JSON blob cannot prove atomic reservations, uniqueness, lease expiry, or concurrent accounting, and periodic checkpoints lose elapsed time on crash. Therefore the contract requires a **relational budget ledger with an atomic reservation/event table** (or another design demonstrating equivalent transactional and crash-recovery guarantees); the exact table/column layout is an unresolved C2 implementation choice, NOT frozen here.

1. **Atomic reservation before dispatch:** in the same DB transaction as the `dispatchedCount < 12` check, insert a uniquely keyed reservation `(logicalRunId, stage, attempt, seq, idempotencyKey)` with `status='RESERVED'` and `leaseExpiresAt`. Unique key prevents duplicate dispatches from concurrent/retried requests. If `used + active_reservations >= 12` → stop with `limitReached='TOOL_CALLS'`, best draft, warning (matching `agent-loop.ts:767-769,912-914`).
2. **Finalization:** on dispatch settlement (success, failure, timeout, malformed arguments), atomically transition reservation to `FINALIZED` and increment committed tool calls. A 13th dispatch must never execute.
3. **Duplicate dispatch prevention:** enforce the unique reservation key at DB level; duplicate tool-call IDs within one model batch remain rejected with zero calls (`agent-loop.ts:875-890`).
4. **Lease expiration and crash recovery:** on process crash the `RESERVED` row remains; after `leaseExpiresAt` a recovery sweep (or next authenticated request for that run) finalizes it as consumed (fail-closed, consistent with D2 "failed and timed-out invocations count"). No in-memory counter is authoritative after restart; `AgentLoop` must be refactored to load cumulative counter state from the ledger at stage start.
5. **Cumulative active execution time across restarts:** each dispatched tool call and each model call records active execution milliseconds derived from a durable `activeStartedAt` plus monotonic accounting of active intervals (human wait excluded). A pure process-local `setTimeout` cannot enforce a cross-stage cumulative limit after restart (T-A12 risk accepted as a real gap). Contractual guarantee: **hard 90-second enforcement holds only while the active interval is durably accounted and checked on every stage entry and dispatch**; if the durable accounting cannot be established, the run must fail closed with `limitReached='TIMEOUT'` rather than claim a hard guarantee. Exact timestamp/interval representation is an open C2 design choice.
6. **Repair rounds:** cumulative `repairRoundsUsed` across both stages, increments at the existing repair point (`agent-loop.ts:1096`), max 2 total.
7. **Concurrency/transactions:** all ledger mutations use row locks or conditional updates inside PostgreSQL transactions; concurrent stage requests are serialized by the shortlist state lock (§4–5). `SPEND_CAP` telemetry catalog mismatch (`event.ts:106`) is noted as pre-existing and must not be silently resolved by weakening limits.

### 8.3 Required AgentLoop refactor (scope only, no implementation here)
Introduce an injectable `BudgetLedger` port + `AgentLoopOptions.initialBudget`/`budgetLedger` and remaining-duration injection so `dispatchedCount` (`:923`), `repairRounds` (`:1096`), and deadline checks (`:667-668, :912`) read/write the **same** persisted ledger. No second counting definition. `onToolCall`/`onRunLogged` remain observers only. `event.ts`/`run-log.ts` catalog extensions are separate governed changes.

---

## 9. Persistence contract (conceptual, additive only)

**[ENGINEERING DECISION]** Distinguishing required invariant, suggested representation, and unresolved choice. No destructive schema changes; preserve T-A8 run identity (`PlanningRun.id` server-minted `randomUUID`, `ownerId` from JWT) and T-A9 report ownership/integrity.

| Entity | Required invariant | Suggested representation | Unresolved choice |
|---|---|---|---|
| `CandidateShortlist` | One shortlist per `PlanningRun`; owner + optional group from server; `status`, `stage`, `attempt`, `version`, confirmation metadata, expiry | `id`, unique `runId` FK→`PlanningRun` CASCADE, `ownerId`, `groupId?`, `status`, `stage`, `version Int`, `confirmedAt?`, `confirmedBy?`, `expiresAt?`, timestamps | Expiry TTL (§10); CASCADE vs SET NULL on owner/group deletion |
| `CandidateItem` | 8–12 stable candidates; unique `placeId` per shortlist; immutable `ordinal` once `READY`; per-member scores/reasoning; `selection`, `pinned`; provenance | `candidateId` UUID PK, `shortlistId` FK CASCADE, `placeId` FK→`Place` RESTRICT, `ordinal Int`, `scores Json`, `reasoning Json`, `selection`, `pinned`, `provenance Json`, `@@unique([shortlistId, placeId])`, `@@unique([shortlistId, ordinal])` | Exact JSON vs relational shape for per-member scores/reasoning/provenance |
| `Plan` → shortlist binding | Non-null `shortlistRunId` on shortlist-workflow Plans; immutable after creation | Additive nullable `Plan.shortlistRunId` FK→`PlanningRun` SET NULL | Whether DB CHECK/constraint can enforce conditional non-null by `mode` |
| Budget ledger & reservations | Atomic reservation/uniqueness/finalization/lease; cumulative calls, active ms, repairs | Relational `BudgetReservation` + `BudgetAccount` (or equivalent transactional tables), NOT a JSON blob | Exact table/columns, active-time durable accounting algorithm |
| Idempotency records | Unique `(ownerUserId, endpoint, key)`, persisted response/resultRef, lease | Relational `IdempotencyRecord` scoped as §5 | Whether to share with existing Save idempotency store |

Profile or dataset changes after generation do **not** silently rewrite scores/eligibility; Save revalidates the final schedule against live authoritative data (`POST-plans-planId-save-contract.md` invariant 6). Active group membership loss disables shortlist commands (uniform `404`) without deleting historical rows. Latest existing migration is `20261223010000_travel_companions` (16 migrations); C2 must add a new additive migration only.

---

## 10. Open decision register (explicitly NOT resolved by C1)

| ID | Decision | Status |
|---|---|---|
| **D-C1-1** | **Pin semantics** — (A) Protected: pin prevents removal from shortlist, does not guarantee inclusion in final schedule; (B) Preferred: strong preference signal, Agent may omit; (C) Required: must appear in final schedule, may make plan infeasible. Engineering recommendation **A (Protected)** is explicitly **NOT APPROVED**. | **OPEN PRODUCT DECISION.** Exact question to Product Owner: *"At confirmation 1, when the user pins a candidate, should pin (A) only protect it from removal from the confirmed shortlist, (B) act as a strong preference that the Agent may omit when hours/travel/rain/cap constraints make inclusion infeasible, or (C) require inclusion in the final Schedule even if that makes the plan infeasible?"* Until answered: persistence may store a `pinned` flag; the UI MUST NOT claim pin guarantees inclusion; schedule generation MUST NOT enforce an assumed semantic; validator rules MUST NOT change. |
| **D-C1-2** | **One-sentence reasoning validation** — bounded-text/schema approach proposed, exact semantic check unresolved. | OPEN engineering/product decision; no brittle punctuation rule frozen. |
| **D-C1-3** | **Shortlist expiry TTL** | OPEN product decision; must not silently assume a value. |
| **D-C1-4** | **Confirmation revocability** — contract treats confirmation as terminal; revocation not supported. | OPEN product decision; do not assume revocation. |
| **D-C1-5** | **Active-time durable accounting algorithm** and exact ledger table shape | OPEN C2 engineering decision; hard 90 s guarantee depends on resolving it (§8.2.5). |
| **D-C1-6** | **Existing documentation discrepancies found during C1 evidence verification:** (a) `docs/contract/POST-planning-runs-contract.md:22-30` lists only `prompt`, `date`, `groupId`, while `planning-run.request.ts:56-63,99-241` now requires `hoursFrom`, `hoursTo`, `startingPoint` and allowlists `amountVnd`; (b) the same contract `:89-113` says "nothing is persisted"/"no run to poll", while `planning-run.service.ts:175-182` persists a `PlanningRun` ownership row; (c) `docs/contract/POST-plans-planId-save-contract.md:318-330` omits the implementation-added `409 places-not-confirmed` (`plans.controller.ts:634-644`, not persisted for idempotent replay); (d) `apps/api/src/observability/event.ts:106` closes `LIMITS` to `REPAIR_ROUNDS/TOOL_CALLS/TIMEOUT`, so `SPEND_CAP` cannot be emitted as a `run.stopped_by_limit` attribute (`agent-loop.ts:356-391`). | Documented honestly; separate governed doc/contract updates recommended, not silently applied beyond recording `409 places-not-confirmed` in `CANDIDATE-SHORTLIST-API.md` §9. |

---

## 11. Implementation sequence (C2–C10, dependencies and exit criteria)

1. **C2 — Additive persistence, repositories, ledger schema.** Depends: C1 + budget ledger design decision D-C1-5 (storage shape). Scope: additive migration, `CandidateShortlist`/`CandidateItem`, nullable `Plan.shortlistRunId`, relational budget/reservation and idempotency records (§8–9). Exit: migration applies on PostgreSQL; legacy rows and `PlanningRun` ownership intact; concurrency tests for unique constraints and reservation locks. Non-goal: pin enforcement or UI.
2. **C3 — Candidate collection, scoring, and `AgentLoop` budget refactor.** Depends: C2. Scope: shortlist collection via the seven tools, model-proposed 0–10 scores/reasoning with backend validation (§7), injectable `BudgetLedger` in `AgentLoop` (§8.3). Exit: fixture tests prove 12-call/90-s/2-repair accounting across two stages, crash recovery, and no second counting definition. Non-goal: 90-second hard guarantee if durable active-time accounting is unresolved.
3. **C4 — Shortlist API and authorization.** Depends: C2, C3. Scope: `POST /planning-runs/shortlists`, `GET .../shortlist`, owner-only uniform `404`, ETag. Exit: API E2E privacy/authorization/unknown-field tests.
4. **C5 — Remove/pin/restore and Confirmation 1.** Depends: C4. Scope: `PATCH .../shortlist`, `POST .../confirm`, state machine, idempotency. **Pin enforcement in schedule generation is gated on D-C1-1 product approval**; persistence of `pinned` flag only. Exit: E2E remove/pin persist across reload, confirmation idempotency/concurrency, stale ETag.
5. **C6 — Schedule construction and H1 gate.** Depends: C5. Scope: `POST .../schedule` delegating to `PlanDraftService.create`; `shortlistRunId` allowlist and confirmation check; `PATCH` binding preservation (§3). Exit: direct API bypass tests (§12), H1 invariant proven at service/persistence boundary.
6. **C7 — Frontend shortlist UI.** Depends: C4–C6 + D-C1-1 (to avoid claiming pin guarantees inclusion). Scope: shortlist screen with remove/pin/confirm, no schedule UI before confirmation. Exit: frontend tests.
7. **C8 — F4/F5/F6 integration.** Depends: C7. Scope: wire two-stage flow into screens; keep Save validator authoritative. Exit: full root `npm test`, lint, typecheck, formatting.
8. **C9 — Legacy/manual/CLI/eval compatibility.** Depends: C6–C8. Scope: regression verification of unchanged paths. Exit: legacy Agent E2E, manual mode, CLI, `eval.mjs` all green.
9. **C10 — PostgreSQL and two-account browser verification.** Depends: C9. Scope: row-lock concurrency, PA#6 main flow demo, fixture vs live-model evidence separation. Exit: PostgreSQL integration green + two-account browser check.

---

## 12. Required verification evidence (future tasks)

- **Direct API bypass tests (C6):** `POST /plans` with unconfirmed `shortlistRunId` → `409 shortlist-not-confirmed`; forged confirmation metadata or unknown fields → `400 unknown-field`; another user's `shortlistRunId` → `404 shortlist-not-found`; shared editor attempting to bind or clear `shortlistRunId` → refusal; `PATCH /plans/:planId` with `shortlistRunId` field → `400 unknown-field`; `POST .../schedule` before confirmation → `409 shortlist-not-confirmed`; duplicate schedule creation → same `planId` or `409 schedule-already-generated`.
- **State/idempotency/concurrency:** GET non-mutation, stale ETag `412`, concurrent confirm/schedule, crash lease expiry, same-key replay after timeout, PostgreSQL `FOR UPDATE` evidence.
- **Budget:** 13th tool call never dispatched, failed/timed-out/malformed calls counted, 2 total repairs, human wait excluded, cumulative 90 seconds across stages, restart cannot reset counters.
- **Scoring:** exact active-member coverage, integer 0–10 no clamping, grounded `placeId`, no client scores/reasoning, no names/emails to model.
- **Preservation:** legacy 20 `planning-runs.e2e-spec.ts`, `draft-lifecycle.e2e-spec.ts` D-15/D-16, manual mode, CLI, `eval.mjs`, Save `409 places-not-confirmed` semantics.
- Fixture/contract tests prove behavior only; live-model quality evidence is separate and reported honestly.
