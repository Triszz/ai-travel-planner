# Candidate workflow C3 implementation plan — design reconciliation gate (T-A17 / C3-A)

- **Contract status:** DESIGN-ONLY implementation contract for C3. Reviewed and approved before C3 runtime work starts; it does **not** by itself implement or approve unresolved product decisions.
- **Date:** 2026-12-27
- **Branch / starting HEAD:** `phase-b-implementation` / `b813cad4dc28f9c1caae3d22d63764a2987d4feb`
- **Relationship:** Refines `docs/contract/CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md` (§§1, 4, 5, 7–11), `docs/contract/CANDIDATE-SHORTLIST-API.md`, and `docs/contract/CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md` (§§2, 5, 6). The contract files are **not** modified. `agent-tools-contract.md`, `POST-planning-runs-contract.md`, and `POST-plans-planId-save-contract.md` remain authoritative for their existing surfaces.
- **Decision labels:** `FROZEN` (directly required by the existing contract), `ENGINEERING DECISION` (defensibly derived from contract + current implementation), `PRODUCT OWNER APPROVAL REQUIRED` (product behavior or explicit open decision), `BLOCKED` (insufficient evidence for a safe decision).
- **Scope discipline:** No runtime code, Prisma schema, migration, configuration, or test file is changed by this document. All line references below were verified against the current source at the starting HEAD.

---

## 0. Executive verdict

**The C3 architecture is coherent and implementable. C3 implementation is READY TO BEGIN for the budget-ledger refactor and the deterministic collection/scoring core, subject to three explicit product-owner approvals that must not be guessed:**

1. **Shortlist shortfall policy (A7 / A8)** — what to do when fewer than 8 eligible candidates are available, and whether >12 available places should be capped deterministically at 12 or resolved through model selection. The frozen contract fixes "8–12 candidates" (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:18`, `CANDIDATE-SHORTLIST-API.md:29,31,56,110`) but does not state a fallback. C3 must implement **fail-closed `422 shortlist-invalid` / `COLLECTION_FAILED`** until answered; it must not silently relax the minimum, pad with ineligible places, or invent extra places.
2. **Exact `OPERATION_WINDOW_MS` value (D)** — architecture gate §2.4:83–84 requires `OPERATION_WINDOW_MS` to be ≥ the authorisation bound of one provider operation and calls the exact value a **RECOMMENDATION, not approved**. The safe relationship is derivable and frozen; the numeric constant is `PRODUCT OWNER APPROVAL REQUIRED` (recommendation 15,000 ms). Until approved, C3 uses a fail-closed injected constant so no test or implementation claims an unapproved value.
3. **D-C1-2 exact reasoning acceptance** — architecture gate §3.3:129–132 already gives a defensible **ENGINEERING DECISION** (trimmed non-empty string, no brittle punctuation heuristic, deterministic shape/coverage/grounding), but the exact maximum length (recommended 240 chars) and whether a strict semantic "one sentence" check is required remain `PRODUCT OWNER APPROVAL REQUIRED` per `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:130,178`.

Two additional open decisions are **documented, not blockers for C3**: `D-C1-3` TTL value (C4/C5), `D-C1-4` confirmation revocability (C5), and `D-C1-1` pin semantics (C5/C7 — `pinned` is stored as a boolean only, never enforced in C3). `D-C1-6` is resolved in §E below as a governed telemetry catalog change proposal, not a silent edit.

**Technical honesty constraint:** the durable ledger enforces a hard cap on *durably accounted active Agent execution* (90,000 ms) with conservative charging of an orphan `ExecutionWindow`. Exact actual elapsed time after a crash and remote provider execution/billing after client abort are **unobservable** (`node_modules/@google/genai/dist/genai.d.ts:7582-7587`). This is recorded as an accepted unresolved technical risk, never claimed as solved.

---

## 1. Confirmed C3 scope and exact sources

| Requirement | Contract source | Classification |
|---|---|---|
| Candidate collection via existing seven-tool architecture, checked dataset, eligibility, no invented places | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:18-19,26; :157-169`; `agent-tools-contract.md:17,93,161-171,188-201` | `FROZEN` |
| 8–12 eligible grounded candidates, stable `candidateId` + `ordinal`, unique `placeId`, no schedule before Confirmation 1 (H1) | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:18-22,58-66`; `schema.prisma:730-797`; `CANDIDATE-SHORTLIST-API.md:29,56` | `FROZEN` |
| Model proposes integer `0..10` + one-sentence reasoning per active member; backend validates structure, coverage, range, grounding; no clamping or fabrication | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:19,120-130`; `agent-tools-contract.md:188-201` | `FROZEN` |
| Injectable `BudgetLedger` port + `AgentLoopOptions.initialBudget` + `AgentLoopOptions.budgetLedger` + remaining-duration injection; one accounting source; 12 calls / 2 repairs / 90,000 ms cumulative across collection + schedule; human wait excluded; no 13th dispatch | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:134-153`; `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:§2.1-2.6, §5.3`; `docs/DECISIONS.md:46`; `AI-LOG.md:2142,2183-2188` | `FROZEN` |
| `onToolCall` / `onRunLogged` remain observers only | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:153`; `agent-loop.ts:127-138,152-163,341-347,708-763,980-990` | `FROZEN` |
| C3 is the next task after C2-B; C2-C does not exist | `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:189`; `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:158-172` | `FROZEN` |
| Exact per-operation time window, shortfall fallback, exact reasoning length/semantics, telemetry catalog extension | `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:83,110,130`; `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:130,178` | `PRODUCT OWNER APPROVAL REQUIRED` / `ENGINEERING DECISION` per §§B, D, E |

**Explicit non-goals for C3 (belong to C4–C10):** HTTP endpoints and DTOs (C4), PATCH remove/pin/restore and Confirmation 1 (C5), `POST /schedule` and `PlanDraftService.create` H1 gate (C6), frontend (C7–C8), legacy/manual/CLI/eval regression (C9), full PostgreSQL two-account demo (C10). C3 provides the application services, ports, and fixtures those later tasks wire into HTTP.

**Discrepancy record (do not rely on stale docs):**
- `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:18` names `isEligiblePlace` from `agent-tools-contract.md §4.2`; `agent-tools-contract.md:171` describes eligibility as "valid opening hours and at least one valid menu item", while the actual implementation `apps/api/src/places/domain/place-eligibility.ts:95-108` additionally requires a valid `ticketPriceVnd`. `places.service.ts:206-211` and `get-menu.tool.ts:59-64` use the same domain function, so C3 follows the **implementation** (`isEligiblePlace`) as the single source of truth.
- `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:57` says finalization chooses "count at reservation creation", while the **implemented C2-B** `prisma-budget.persistence.ts:461-483` counters calls **on finalization** and counts **active holds via `OPEN` `ExecutionWindow` rows**. C3 follows the implemented C2-B semantics; no second counting definition is introduced.
- `AI-LOG.md:2183` accurately describes the C2-B implementation; `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:110` proposes telemetry event names that do not yet exist in `event.ts:139-284`. C3 does **not** emit them without the governed catalog change in §E.

---

## 2. Current architecture and call graph

### 2.1 Legacy single-stage Agent path (must remain unchanged)

```
POST /api/v1/planning-runs
  -> PlanningRunsController.create (planning-runs.controller.ts:27-44)
    -> parsePlanningRunBody (planning-run.request.ts)
    -> PlanningRunService.run (planning-run.service.ts:165-269)
       - TrustedRequestContextBuilder.build (:168), randomUUID() (:170)
       - runs.record({runId, ownerId, groupId, createdAt}) (:177-182)
       - aliasMap / spendingLimitLine / holidayLine (:188-214)
       - loopFor(groupId, identity).run(userRequest, context) (:216-234)
  -> AgentModule AGENT_LOOP_FOR factory (agent.module.ts:154-207)
    -> buildAgentLoop (agent.composition.ts:640-664)
       -> buildToolRegistry (agent.composition.ts:268-448): all 7 tools
       -> buildDraftValidator (agent.composition.ts:480-637)
       -> new AgentLoop({model, registry, now, validateDraft, onRunLogged, telemetry, runLogIdentity})
  -> AgentLoop.run (agent-loop.ts:663-1115)
     - startedAt/deadline locals (:667-668), dispatchedCount (:679), repairRounds (:706)
     - model.complete({system: SYSTEM_PROMPT, tools, timeoutMs: deadline-now, signal}) (:811-821)
     - withinDeadline race (:299-331)
     - dispatchedCount >= 12 check (:912-914), dispatchedCount += 1 (:923)
     - registry.dispatch(name, args, context, observe) (:934-940; registry.ts:180-279)
     - parseSchedule (:1024-1037), validateDraft.validate (:1041-1070)
     - repairRounds >= 2 check (:1079-1094), repairRounds += 1 (:1096)
     - logged() single exit (:708-763): runController.abort + telemetry + onRunLogged
```

**Legacy CLI bypass path (must remain unchanged):** `apps/api/src/cli/agent-run.cli.ts:335-357` constructs `new AgentLoop({...})` directly with `buildToolRegistry`/`buildDraftValidator` and file-only data, and `apps/api/src/cli/retrying-model.ts:1-47` wraps the model with bounded retries observing `request.signal`. `travel-eval/eval.mjs` remains offline BAR.

### 2.2 C2-B durable ledger primitives (already implemented)

```
CandidateWorkflowModule (candidate-workflow.module.ts:18-56) exports:
  CANDIDATE_SHORTLIST_REPOSITORY, CANDIDATE_ITEM_REPOSITORY,
  BUDGET_PERSISTENCE_REPOSITORY, IDEMPOTENCY_REPOSITORY
BudgetPersistenceRepository (repositories/budget-ledger.port.ts:18-59):
  getOrCreateAccount, lockAccount, snapshot, recoverExpiredLeases,
  reserveToolCall, finalizeReservation, incrementRepairRound, createAttempt, inTransaction
PrismaBudgetPersistenceRepository (repositories/prisma/prisma-budget.persistence.ts):
  - BUDGET_LIMITS = 12 / 2 / 90_000 (persistence.types.ts:8-12)
  - lockAccount: SELECT ... FOR UPDATE (:100-118)
  - reserveToolCall (:230-358): lock -> recover -> fence ExecutionAttempt ->
    reject if toolCallsUsed + count(RESERVED) >= 12 (:272-283) or
    activeMsUsed + sum(OPEN.reservedMs) + reservedMs > 90_000 (:284-297) ->
    insert BudgetReservation + ExecutionWindow, advance nextToolSeq/nextWindowSeq
  - finalizeReservation (:363-499): lock -> fence worker + attempt -> idempotent replay or
    conflict -> close window -> toolCallsUsed += 1 -> reservation FINALIZED(outcome) ->
    activeMsUsed += actualMs (<= reservedMs)
  - recoverExpiredLeases (:176-228): worker-independent; expired OPEN charges full
    reservedMs once; expired RESERVED -> FINALIZED('interrupted') charging 1 call
  - incrementRepairRound (:528-626): lock -> recover -> duplicate operationId replay ->
    fence -> reject at 2 without mutation -> repairRoundsUsed += 1 + IdempotencyOperation
  - createAttempt (:629-661): ExecutionAttempt unique (logicalRunId, stage, attempt)
```

**Key C2-B facts that constrain C3:**
- `reserveToolCall` **combines** one tool-call reservation and one `ExecutionWindow` reservation in the same transaction; C3 cannot reserve a tool call without reserving an execution window, nor vice versa, unless a new primitive is added.
- `reserveToolCall` requires a **pre-existing `ExecutionAttempt` row** with `status='STARTED'` and unexpired `leaseExpiresAt` matching `(logicalRunId, stage, attempt, workerId)` (`:252-270`). `createAttempt` requires a pre-existing `BudgetAccount` (`:643-647`). Therefore stage start must call `getOrCreateAccount` → `createAttempt` before `AgentLoop.run`.
- `finalizeReservation` requires `actualMs` to be an integer `0..reservedMs` (`:368-371,448-452`); an overrun cannot be force-fitted into an undersized window.
- `recoverExpiredLeases` runs lazily inside `snapshot`, `reserveToolCall`, `incrementRepairRound`, `createAttempt` (`prisma-budget.persistence.ts:129-132,246-249,543-546,643-646`) — no background scheduler.

---

## 3. Proposed application architecture

```
ShortlistCollectionService (C3 application service; HTTP wiring deferred to C4)
  inputs: authenticated TrustedPlanningContext, PlanningRunInput (server-owned runId)
  dependencies: BudgetPersistenceRepository (via BudgetLedger), CandidateShortlist/Item repos,
                ToolRegistry (stage-scoped), ModelProvider, validator, now(), clock
  1. getOrCreateAccount(runId) + recoverExpiredLeases
  2. create or load CandidateShortlist(status='COLLECTING', stage='COLLECTION', attempt=n)
  3. createAttempt(logicalRunId=runId, 'COLLECTION', n, workerId, leaseExpiresAt)
  4. build AgentLoop via buildAgentLoop with:
       initialBudget = snapshot(runId) + remainingDurationMs,
       budgetLedger = BudgetLedger(port adapter),
       stage = 'COLLECTION', attempt = n, workerId, execution identity
  5. loop.run(collectionPrompt, context) -> CollectionOutput (NOT a Schedule)
  6. parse + validate shortlist response; persist CandidateItem rows + scores/reasoning/provenance
  7. transactional shortlist transition COLLECTING -> READY or COLLECTION_FAILED
```

**Stage identity and shared ledger identity (§C):** `logicalRunId` is the server-minted `PlanningRun.id` (`randomUUID`) for both stages. Stage 2 calls the exact same `getOrCreateAccount(runId)` / `snapshot(runId)` and receives the accumulated `toolCallsUsed`, `repairRoundsUsed`, `activeMsUsed`, `nextToolSeq`, `nextWindowSeq`; no counter is ever reset on stage transition, retry, or worker restart. `stage ∈ {'COLLECTION','SCHEDULE'}` and `attempt` is monotonic per stage, stored on `CandidateShortlist` (`schema.prisma:746-747`) and `ExecutionAttempt` (`:875-894`). `workerId = randomUUID()` per stage attempt, minted server-side.

**Separation of concerns:** `BudgetLedger` is the **single source of truth** for 12 / 2 / 90,000 accounting. `AgentRunResult.toolCalls`, `AgentRunResult.repairRounds`, `onToolCall`, `onRunLogged`, and telemetry are **derived observers** used for diagnostics and run logs (`run-log.ts:24-36,54-75`); they never authorize or refuse a dispatch.

---

## 4. A. Candidate collection lifecycle

### A1–A2. Tool selection (seven-tool architecture, stage-scoped exposure)

`SEVEN_TOOL_NAMES` (`apps/api/src/agent/tools/registry.ts:26-34`) is the frozen closed allowlist: `get_profile`, `search_places`, `get_menu`, `get_travel_time`, `get_weather`, `compute_cost`, `validate_plan`. The prompt passed to the collection stage lists **only the collection subset**; the registry still contains all seven (no eighth tool, no renamed parameter), but collection system instructions forbid calling schedule-only tools, and the collection validator rejects any trace of schedule construction.

| Tool | Collection | Rationale / source |
|---|---|---|
| `get_profile` | **Yes** | interests, visited place IDs, budget/cap context; no names/emails (`get-profile.tool.ts:14-27,33-44`; `agent-tools-contract.md:74-84`) |
| `search_places` | **Yes** | checked eligible places with `id`, `name`, `type`, `district`, `setting`, `priceLevel`, `ticketPriceVnd`, `open` (`search-places.tool.ts:44-65,87-98`) |
| `get_weather` | **Yes (optional)** | rain/holiday context used for preference reasoning; `NO_DATA` never means dry (`get-weather.tool.ts:5-12`; `agent-tools-contract.md:120-122`) |
| `get_menu` | **Optional, evidence-only** | authoritative menu items and prices for grounding reasoning; must not be used to assemble stops (`get-menu.tool.ts:6-13,66-77`) |
| `get_travel_time` | **No** | only meaningful for two chosen stops of a route (`get-travel-time.tool.ts:9-15`, `SYSTEM_PROMPT` `agent-loop.ts:200`) |
| `compute_cost` | **No** | requires `PlanStop[]` with times/items (`compute-cost.tool.ts:23-44`) |
| `validate_plan` | **No** | requires `PlanStop[]` and evaluates the final schedule (`validate-plan.tool.ts:15-38`) |

**ENGINEERING DECISION:** stage-scoped prompt/validator restriction rather than modifying `ToolRegistry` or `SEVEN_TOOL_NAMES`, preserving `agent-tools-contract.md:17` ("Exactly seven tools") and `registry.assertComplete()` (`agent.composition.ts:445`). If a collection response requests a schedule-only tool, the collection validator treats it as a schema violation consuming shared budget (never silently ignored). Classification: `ENGINEERING DECISION`.

### A3. Avoiding premature schedule generation (H1)

The collection output schema (`§B1`) contains **no `days`, `stops`, `startAt`, `endAt`, or `selectedItems` fields**. `parseSchedule` is **not** called in the collection stage; collection uses a dedicated parser. The collection prompt requires candidate IDs, scores, and reasoning only. Backend enforces H1 by refusing to construct `Schedule`, `Plan`, `PlanRevision`, or `Publication` from a `COLLECTING` shortlist; H1's full non-bypassable API gate is C6 (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:58-66`) and remains out of C3 scope. `FROZEN`.

### A4–A5. Duplicates, ordering, and stable identities

- **Tool data is source of truth:** only `placeId` values present in `search_places` tool output (and passing `isEligiblePlace` via `PlacesService.search`, `places.service.ts:206-211`) may enter the shortlist. No model-invented place IDs.
- **Duplicate handling:** exact `placeId` deduplication in the backend before persistence, keyed by the database constraint `@@unique([shortlistId, placeId])` (`schema.prisma:794`); case/whitespace normalization is **not** performed (IDs are exact DB keys). A duplicate in model output is rejected as invalid collection output — not silently collapsed — so the model's output is validated deterministically. `CandidateItem` rows also enforce `@@unique([shortlistId, ordinal])` (`:795`).
- **`candidateId`:** server-minted `randomUUID()` at insert (`schema.prisma:772-773`), never model- or client-supplied (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:128`; `CANDIDATE-SHORTLIST-API.md:45`).
- **`ordinal`:** 1..N assigned **by backend** from deterministic ascending `placeId` order of the validated tool-grounded set (or explicit ascending ordinal order proposed by the model if strictly validated for uniqueness/completeness, then re-indexed 1..N by backend). **ENGINEERING DECISION:** deterministic ascending `placeId` order removes model-order nondeterminism and makes retries byte-identical; `ordinal` is immutable once `READY` (`schema.prisma:776`; `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:78`).

### A6. Collection retries and idempotency

Each retry creates a **new** `ExecutionAttempt` with monotonic `attempt` for `stage='COLLECTION'` (`createAttempt`, `prisma-budget.persistence.ts:629-661`; `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:89`) and reuses the **same** `logicalRunId` / `BudgetAccount`. Retries never reset counters. A retried request whose `workerId` is stale cannot reserve or finalize (`WorkerFenceError`). A duplicate tool-call identity `(logicalRunId, stage, attempt, seq)` is rejected by `@@unique([logicalRunId, stage, attempt, seq])` (`schema.prisma:843`) and mapped to `WorkerFenceError` (`prisma-budget.persistence.ts:353-355`). `FROZEN` + `ENGINEERING DECISION` for attempt-key derivation.

### A7–A8. Fewer than 8 / more than 12 eligible candidates

The contract fixes the shortlist size as **8–12** (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:18,78`; `CANDIDATE-SHORTLIST-API.md:29,31,56,110`) and does **not** specify a shortfall fallback. Therefore:
- **< 8 eligible candidates:** `PRODUCT OWNER APPROVAL REQUIRED` for product outcome (e.g. fail vs relax vs different date). C3 implements **fail-closed** `COLLECTION_FAILED` → `422 shortlist-invalid` (`CANDIDATE-SHORTLIST-API.md:31,110`) with a truthful count and no partial shortlist promoted to `READY`. No padding, no ineligible places, no invented places.
- **> 12 eligible candidates:** `ENGINEERING DECISION` (bound already fixed) — backend rejects a model output containing >12 unique grounded `placeId`s as `422 shortlist-invalid` and requests a repair round within the shared budget; no silent truncation of model intent. If the dataset has >12 eligible places overall, the model must select 8–12 through `search_places` filters; this is consistent with the fixed 12-call budget. Product Owner may later prefer deterministic server-side ranking/capping — `PRODUCT OWNER APPROVAL REQUIRED` if that behavior is wanted.

### A9–A10. Partial results and resumed logical runs

- **Partial collection failure:** no `CandidateItem` rows are committed on `COLLECTION_FAILED`; `CandidateShortlist` remains with `status='COLLECTION_FAILED'`, `stage='COLLECTION'`, `attempt=n`, `version` unchanged for audit. Tool-call and execution-time charges are **committed** and never refunded (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:77,89`; `docs/DECISIONS.md:46`).
- **Resume:** request-triggered `recoverExpiredLeases(runId)` runs before any reservation or state transition (`prisma-budget.persistence.ts:246-249`, `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:107`). `snapshot(runId)` supplies the authoritative remaining budget. If `COLLECTION_FAILED` and budget remains, a new attempt may be created; if budget is exhausted, the run fails closed with `TOOL_CALLS` / `TIMEOUT` / `REPAIR_ROUNDS` and no further dispatch. **GET routes never recover or mutate state** (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:86`; `CANDIDATE-SHORTLIST-API.md:38`).
- **No schedule before Confirmation 1:** enforced by absence of `Schedule` in collection output and failure of any collection response containing schedule fields. `FROZEN`.

---

## 5. B. Scoring and reasoning design

### B1. Exact collection response schema

One JSON object (code-fenced JSON tolerated by the same `extractJson` idiom as `agent-loop.ts:233-256`, but parsed by a **dedicated collection parser**, never `parseSchedule`):

```json
{
  "candidates": [
    {
      "placeId": "<exact id returned by search_places>",
      "scores": { "me": 8, "m1": 6 },
      "reasoning": {
        "me": "Has a broad indoor menu and short travel time from the starting point.",
        "m1": "Matches the stated interest in cafes and stays within the effective cap."
      }
    }
  ]
}
```

Keys in `scores` and `reasoning` are **server-owned participant aliases** (`me`, `m1`, ...) derived from `buildParticipantAliases` (`agent.composition.ts:138-150`; `planning-run.service.ts:188-208`), never user IDs, names, or emails. For individual runs, the only key is `me`. Both maps must have the **exact same key set** equal to the active member alias set. `CandidateItem.scores`/`reasoning`/`provenance` are JSON columns (`schema.prisma:778-787`), so the shape fits C2-A storage without migration. `ENGINEERING DECISION` (derived from `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:126-128`, `schema.prisma:778-787`).

### B2–B3. Integer score, coverage, duplicate validation

- Every score must be a JSON number with `Number.isInteger(score) && score >= 0 && score <= 10`. Reject decimals, numeric strings, booleans, `null`, `-0` acceptable as `0`, `NaN`/`Infinity` impossible in JSON, out-of-range. **No clamping, no substitution, no omission-backed default** (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:125`). `FROZEN`.
- **Coverage:** exact active-member alias set for both `scores` and `reasoning` on **every** candidate; missing or extra members rejected (including empty interests: `get_profile` returning `[]` is truthful and every active member still requires a score/reasoning, `:126`).
- **Duplicates:** duplicate `placeId` entries in `candidates` → rejected as invalid model output; duplicate JSON object keys in a map → rejected by strict parser (not last-wins). `FROZEN` + `ENGINEERING DECISION` on strict duplicate-key parsing.

### B4–B6. Grounding and unsupported claims

**Deterministic backend grounding checks (hard gate):**
1. `placeId` must appear in the tool-observed `search_places` results for this collection attempt **and** pass `isEligiblePlace` via current `PlacesService`/`PlaceRepository` (`places.service.ts:206-211`; `place-eligibility.ts:95-108`).
2. `scores`/`reasoning` must be per active member only (no names/emails sent to model; `get-profile.tool.ts:25-26`).
3. **Evidence-field grounding:** the backend constructs a tool-derived evidence envelope per candidate from actual tool responses (`PlaceSummary` fields: `type`, `district`, `setting`, `priceLevel`, `ticketPriceVnd`, `open`; optional `get_profile` interests/visited/cap; optional `get_weather` rain/holiday; optional `get_menu` item names/prices) and stores a hash/reference in `CandidateItem.provenance`. Every reasoning string is checked for **type, non-emptiness after trim, max length, no control characters**, and **bounded lexical grounding** (no raw user IDs/names/emails, no URLs, no numeric price/time/cap claim that contradicts the tool evidence envelope). **ENGINEERING DECISION:** full semantic entailment of arbitrary natural language cannot be proven deterministically without a second model call (which would itself spend budget and is not allowed to fabricate/correct reasoning); the backend therefore enforces schema + identity + provenance + hard contradiction checks and records that semantic truthfulness remains a **model-quality / human-review criterion**, matching `agent-tools-contract.md:199` and `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:124,127`.
4. **Do not introduce brittle punctuation or sentence-count heuristics.** Counting `.`/`!`/`?` fails on abbreviations, decimals, and quoted names and does not establish semantic sentence count (`CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:131-132`). `ENGINEERING DECISION`.

### B7. D-C1-2 classification and failure behavior

| Aspect | Classification | Decision |
|---|---|---|
| Trimmed non-empty string per active member, no control chars, exact coverage, no punctuation heuristic | `ENGINEERING DECISION` | Accepted from `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:129-132` and `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:130` |
| Exact max length (recommended 240 chars) | `PRODUCT OWNER APPROVAL REQUIRED` | Recommended 240; unapproved until Product Owner confirms |
| Strict semantic "one sentence" rejection vs prompt + human/live-model quality review | `PRODUCT OWNER APPROVAL REQUIRED` | C3 prompts for one sentence, does **not** deterministically reject two sentences; `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:178` remains open |
| Missing, malformed, duplicate, ungrounded, or non-integer scoring output | `FROZEN` | Treated as a schema/repair violation; no silent clamping, no fabricated reasoning, no partial shortlist; consumes shared repair/tool budget per `§B8` |

### B8. Budget consumption on failed scoring response

`FROZEN` by `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:129` ("consumes the shared tool/repair budget per `AGENT_LIMITS`") reconciled with current `AgentLoop` (`agent-loop.ts:875-892,1079-1096`):
- The **model response** carrying malformed scoring already consumed one `ExecutionWindow` (active time) at the model call; it does **not** consume a tool call unless a tool was dispatched in that turn.
- The **repair prompt** sent to ask the model to correct the scoring output consumes one durable repair round via `incrementRepairRound`, using a unique `operationId` derived from `(logicalRunId, stage, attempt, repairIndex)` so a retried request cannot double-charge that repair. If `repairRoundsUsed >= 2`, stop with `finish('REPAIR_ROUNDS')` and best available diagnostic warnings (`agent-loop.ts:1079-1094`).
- Duplicate tool-call IDs within one model batch are rejected before dispatch with zero tool calls (`agent-loop.ts:875-892`).
- A final invalid scoring response after 2 repairs → `COLLECTION_FAILED` → `422 shortlist-invalid`. No 3rd repair, no soft-clamped shortlist.

### B9. Recommendation vs hard backend authority

Model-proposed scores/reasoning are **recommendations**, never business values. Backend authority stays with `isEligiblePlace` (eligibility), `PlanRules`/`DefaultPlanValidator` (hours, travel, rain, cost, caps, totals), and the Save validator (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:1,124`; `agent-tools-contract.md:188-201`). Scores never alter eligibility, budget calculation, or confirmation/binding rules.

---

## 6. C. BudgetLedger and AgentLoop integration design

### C1. Application-level `BudgetLedger` interface (new port, C3)

`BudgetPersistenceRepository` (`repositories/budget-ledger.port.ts:18-59`) is the **persistence** port (SQL transactions, `client?`, `workerId`, `leaseExpiresAt`). `AgentLoop` must not import Prisma or know transaction clients. C3 introduces an application-level `BudgetLedger` (new file proposed at `apps/api/src/agent/loop/budget-ledger.ts`) backed by `BudgetPersistenceRepository`:

```typescript
export interface BudgetSnapshotView {
  readonly logicalRunId: string;
  readonly toolCallsUsed: number;
  readonly reservedToolCalls: number;
  readonly remainingToolCalls: number;
  readonly repairRoundsUsed: number;
  readonly remainingRepairs: number;
  readonly activeMsUsed: number;
  readonly reservedActiveMs: number;
  readonly remainingActiveMs: number;
  readonly nextToolSeq: number;
  readonly nextWindowSeq: number;
}

export interface BudgetLedger {
  readonly logicalRunId: string;
  readonly stage: 'COLLECTION' | 'SCHEDULE';
  readonly attempt: number;
  readonly workerId: string;
  readonly initialBudget: BudgetSnapshotView;
  /** Monotonic remaining duration (ms) for this active stage interval. */
  remainingDurationMs(): number;
  /** Atomically reserve one tool dispatch + one execution window before dispatch. */
  reserveToolCall(input: { readonly reservedMs: number }): Promise<{
    readonly reservationId: string;
    readonly seq: number;
    readonly windowSeq: number;
    readonly snapshot: BudgetSnapshotView;
    readonly limit: 'TOOL_CALLS' | 'TIMEOUT' | null;
  }>;
  /** Record dispatch outcome and measured active duration (<= reservedMs). */
  finalizeReservation(input: {
    readonly reservationId: string;
    readonly outcome:
      | 'success' | 'failure' | 'timeout'
      | 'invalid-arguments' | 'interrupted';
    readonly actualMs: number;
  }): Promise<void>;
  /** Atomically consume one repair round before sending a repair prompt. */
  incrementRepairRound(input: { readonly operationId: string }): Promise<
    'accepted' | 'duplicate' | 'limit-reached' | 'invalid-ownership-or-state'
  >;
  /** Read the authoritative cumulative snapshot (with lazy recovery). */
  snapshot(): Promise<BudgetSnapshotView>;
}
```

**Adapter mapping to C2-B (no new DB schema):**

| `BudgetLedger` method | C2-B `BudgetPersistenceRepository` call |
|---|---|
| construction / `initialBudget` | `getOrCreateAccount(logicalRunId)` → `createAttempt({logicalRunId, stage, attempt, workerId, idempotencyScope, leaseExpiresAt})` → `snapshot(logicalRunId)` |
| `remainingDurationMs()` | `min(remainingActiveMs, injectedRemainingDurationMs)` from `initialBudget` / injected remaining-duration provider; monotonic stage clock |
| `reserveToolCall` | `reserveToolCall({logicalRunId, stage, attempt, workerId, leaseExpiresAt: now+LEASE_MS, reservedMs, seq: snapshot.nextToolSeq, windowSeq: snapshot.nextWindowSeq})`; map `BudgetLimitError('tool-calls')` → `limit='TOOL_CALLS'`, `BudgetLimitError('active-ms')` → `limit='TIMEOUT'`; map `WorkerFenceError` → stop run with explicit fencing error |
| `finalizeReservation` | `finalizeReservation({logicalRunId, reservationId, workerId, outcome, actualMs})`; map `BUDGET_RESERVATION_OUTCOMES` (`persistence.types.ts:14-20`) |
| `incrementRepairRound` | `incrementRepairRound({logicalRunId, stage, attempt, workerId, operationId})` |
| `snapshot` | `snapshot(logicalRunId)` (includes lazy `recoverExpiredLeases`) |

`ENGINEERING DECISION`. `BUDGET_LIMITS` (`persistence.types.ts:8-12`) is the single numeric definition for 12 / 2 / 90,000; `AGENT_LIMITS` (`agent-loop.ts:48-52`) stays exported for legacy/CLI compatibility and docs, but **no legacy `AgentLoop` enforcement reads it when a `budgetLedger` is injected**.

### C2. `AgentLoopOptions` additions and remaining-duration injection

```typescript
export interface AgentLoopOptions {
  // ... existing fields unchanged (model, registry, now, validateDraft,
  //     onRunLogged, onToolCall, telemetry, spendLedger, runLogIdentity)
  readonly budgetLedger?: BudgetLedger;
  readonly initialBudget?: BudgetSnapshotView;
  readonly remainingDurationMs?: () => number;
}
```

- `initialBudget` is the authoritative cumulative budget loaded from `BudgetLedger.snapshot()` at stage entry (arbitrary injected value only for fixture tests); it supplies stage-start remaining calls, repairs, and active ms, plus the **remaining duration** for `withinDeadline`.
- `remainingDurationMs` is an injected monotonic remaining-duration function (normally backed by `BudgetLedger.remainingDurationMs()` and `BudgetSnapshotView.remainingActiveMs`); it replaces the local `startedAt + AGENT_LIMITS.timeoutMs` deadline (`agent-loop.ts:667-668`). Where the ledger is absent (legacy/CLI), `deadline = this.now() + AGENT_LIMITS.timeoutMs` is preserved verbatim so all existing unit/e2e/CLI tests keep their exact semantics. `ENGINEERING DECISION` + `FROZEN` requirement (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:153`).

### C3. Exact mapping of every existing counter/deadline check

| Current location | Current mechanism | New authoritative source (ledger mode) |
|---|---|---|
| `agent-loop.ts:667-668` (`startedAt`, `deadline`) | run-local wall clock + 90,000 | `initialBudget` + `remainingDurationMs()` / `BudgetSnapshotView.remainingActiveMs` |
| `agent-loop.ts:679` (`dispatchedCount = 0`) | run-local integer | `initialBudget.toolCallsUsed + initialBudget.reservedToolCalls`; refreshed from `budgetLedger.reserveToolCall().snapshot` |
| `agent-loop.ts:706` (`repairRounds = 0`) | run-local integer | `initialBudget.repairRoundsUsed`; checked against 2 via `incrementRepairRound` result |
| `agent-loop.ts:788-790` (`now() >= deadline` → `TIMEOUT`) | local deadline | `remainingDurationMs() <= 0` or `snapshot().remainingActiveMs <= 0` |
| `agent-loop.ts:811-821` (`timeoutMs: deadline - now()`, `signal`) | local deadline + `runController` | `remainingDurationMs()` (bounded by `OPERATION_WINDOW_MS` / reservedMs) + `runController` |
| `agent-loop.ts:829-843` (`TIMED_OUT` / `cancelled`) | local compare | same + `finalizeReservation({outcome:'timeout', actualMs: min(measured, reservedMs)})` |
| `agent-loop.ts:912-914` (`dispatchedCount >= 12`) | local int check | `budgetLedger.reserveToolCall()` refusal (`BudgetLimitError('tool-calls')` → `finish('TOOL_CALLS')`) **before** dispatch |
| `agent-loop.ts:923` (`dispatchedCount += 1`) | local int increment | committed `BudgetReservation` + `ExecutionWindow` row; `seq = reservation.seq` replaces local `seq` (`agent-loop.ts:925`) |
| `agent-loop.ts:947-968` (timeout dispatch) | local observer + `finish('TIMEOUT')` | `finalizeReservation({outcome:'timeout', actualMs})` then `finish('TIMEOUT')` |
| `agent-loop.ts:970-997` (settled dispatch) | local `toolCalls.push` + deadline check | `finalizeReservation({outcome: result.ok?'success':'failure', actualMs})`; `onToolCall` observer unchanged |
| `agent-loop.ts:1011-1018` (`remaining = 12 - dispatchedCount` nudge) | local int | `snapshot().remainingToolCalls` (observer only; never changes enforcement) |
| `agent-loop.ts:1079-1094` (`repairRounds >= 2` → `REPAIR_ROUNDS`) | local int check | `budgetLedger.incrementRepairRound()` → `limit-reached` / `invalid-ownership-or-state` |
| `agent-loop.ts:1096` (`repairRounds += 1`) | local int increment | durable `repairRoundsUsed += 1` + `IdempotencyOperation` with unique `operationId` |
| `agent-loop.ts:708-763` (`logged()` single exit) | telemetry + `onRunLogged` observers | unchanged as observers; must not finalize or mutate ledger beyond in-flight reservation settlement on each dispatch exit |

**No local counters remain as an independent enforcement mechanism in ledger mode.** `AgentRunResult.toolCalls` and `AgentRunResult.repairRounds` remain populated from `snapshot()` for response shape compatibility. `onToolCall` (`agent-loop.ts:341-347,980-990`), `onRunLogged` (`:730-749`), `buildRunLogEntry` (`run-log.ts:54-75`), and `TelemetryRecorder` remain pure observers. `FROZEN`.

### C4. Reservation/finalization lifecycle, fencing, and crash recovery

1. **Before dispatch:** `reserveToolCall` commits `BudgetReservation(status='RESERVED')` + `ExecutionWindow(status='OPEN', reservedMs=OPERATION_WINDOW_MS)` under `BudgetAccount FOR UPDATE`, after `recoverExpiredLeases` and `ExecutionAttempt` fencing (`prisma-budget.persistence.ts:239-347`). No DB transaction is held across the tool call (architecture gate §2.2:59).
2. **Dispatch:** exactly one `registry.dispatch(...)` with a `timeoutMs` bounded by `min(remainingDurationMs(), reservedMs)` and `runController.signal`.
3. **Settlement:** `finalizeReservation` with monotonic `actualMs >= 0`, `actualMs <= reservedMs`, and fenced `workerId` closes the window, sets `toolCallsUsed += 1`, sets reservation `FINALIZED(outcome)`, and charges `activeMsUsed += actualMs`, releasing the unused hold (`:363-499`).
4. **Crash / lease expiry:** no `try/finally` can observe a process crash. Request-triggered `recoverExpiredLeases(logicalRunId, now)` (`:176-228`) charges full `reservedMs` once for expired `OPEN` windows and finalizes expired `RESERVED` calls as `FINALIZED('interrupted')` consuming one call. A restarted worker with a new `workerId` cannot release that charge.
5. **No second counting definition:** `spend-cap.ts` remains a process-local USD ledger for model calls only (`spend-cap.ts:159-164,254-260`), independent of the 12/2/90,000 execution ledger.

### C5. Legacy compatibility

Legacy `AgentLoop` callers (all existing `agent-loop.spec.ts`, `agent-loop.telemetry.spec.ts`, `planning-runs.e2e-spec.ts`, `agent.composition.*.spec.ts`, `apps/api/src/cli/agent-run.cli.ts:335-357`) omit `budgetLedger`/`initialBudget`, so they keep `AGENT_LIMITS` and local state **unchanged**. `PlanningRunService.run` and `POST /planning-runs` remain single-stage and are not converted to the durable ledger in C3. Legacy runs remain non-H1-compliant as documented (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:39`). `FROZEN`.

---

## 7. D. Operation timeout and provider timeout relationship

### D1. Verified source evidence

- `AgentLoop` passes `timeoutMs: deadline - this.now()` and `signal: runController.signal` to `ModelProvider.complete` (`agent-loop.ts:811-821`). `withinDeadline` races the work against a local `setTimeout` and aborts `runController` when it wins (`:299-331`).
- **Gemini** (`gemini-model-provider.ts:312-380`): creates a local `AbortController` with `setTimeout(Math.max(request.timeoutMs, 1))`, forwards `request.signal`, and passes both `config.abortSignal` and `config.httpOptions.timeout = Math.max(request.timeoutMs, 1)` to `generateContent` (`:319-342`); returns `cancelled` on abort (`:348-350`). `@google/genai@^3.9.0` (`apps/api/package.json:33`): `abortSignal` is **client-only**: "Using it to cancel an operation will not cancel the request in the service. You will still be charged usage for any applicable operations" (`node_modules/@google/genai/dist/genai.d.ts:7582-7587`). `automaticContinuation` defaults `true` (`node_modules/@google/genai/dist/genai.d.ts:7745-7750`), so one logical request may make multiple billed hops; SDK retries are not configured.
- **DeepSeek** (`deepseek-model-provider.ts:378-447`): same local `AbortController` + `setTimeout(Math.max(request.timeoutMs, 1))`, forwards `request.signal`, passes `signal` to `fetch` (`:400-408`), returns `cancelled` on abort (`:433-435`). No retry loop.
- **CLI** `retrying-model.ts:1-47` bounds retries by `request.signal` only for offline CLI; no backend retry wrapper exists.
- Web client aborts at 95 s (`CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:98`). C2-B `assertRequestDomain` accepts `reservedMs ∈ 1..90_000` (`prisma-budget.persistence.ts:45-54`).
- `OPERATION_WINDOW_MS` is **not defined anywhere in source**; `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:83` marks its exact value as a RECOMMENDATION, not approved.

### D2. Safe timeout relationship (architecture decision, exact constant approval required)

Let `OPERATION_WINDOW_MS` be the durable conservative reservation for one adapter-level model/tool operation, and `LEASE_MS` the lease on `ExecutionWindow`/`BudgetReservation`/`ExecutionAttempt`.

**Frozen inequalities (`ENGINEERING DECISION`):**
1. `providerTimeoutMs = min(remainingDurationMs(), OPERATION_WINDOW_MS)` (strictly `<= reservedMs` of the committed `ExecutionWindow`).
2. `0 < OPERATION_WINDOW_MS <= BUDGET_LIMITS.MAX_ACTIVE_MS (90_000)` and `OPERATION_WINDOW_MS >= worst-case authorised single provider request window`, so an aborted remote call cannot be under-charged relative to its local authorization (architecture gate §2.4:83).
3. `LEASE_MS >= OPERATION_WINDOW_MS + clock_skew_margin + db_write_margin`, so a valid in-flight worker's lease does not expire before it can finalize; once `LEASE_MS` expires, recovery charges the full `reservedMs` fail-closed.
4. `actualMs = min(monotonicElapsedMs, reservedMs)`; `finalizeReservation` rejects `actualMs > reservedMs` (`prisma-budget.persistence.ts:448-452`).
5. `min(remainingActiveMs, remainingDurationMs) <= 0` → `finish('TIMEOUT')` before any dispatch; no 90,000 ms wall-clock claim across human waits.

**Exact numeric value:** `PRODUCT OWNER APPROVAL REQUIRED` (recommendation **15,000 ms** for `OPERATION_WINDOW_MS`, with `LEASE_MS = OPERATION_WINDOW_MS + 30_000` recommended for clock/write margin). Do **not** claim this constant is approved or that a larger provider timeout is safe. C3 must inject the approved constant from a single configuration point and derive `providerTimeoutMs` from it; if the provider's configured HTTP timeout ever exceeds `reservedMs`, the integration test must fail.

**Honest limitation (accepted `UNRESOLVED TECHNICAL RISK`):** local `AbortController` aborts only the client-side HTTP request. Remote provider execution and billing after client abort or process crash are **not observable, cancellable, or provably bounded** by this application (`node_modules/@google/genai/dist/genai.d.ts:7582-7587`; `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:100-102`). The enforceable guarantee is strictly **≤ 90,000 ms of durably accounted active local execution** plus conservative charging of `reservedMs` on crash. No claim of remote cancellation or billing cancellation is made.

---

## 8. E. Telemetry and event catalog decision (D-C1-6)

### E1. Current catalog evidence

`apps/api/src/observability/event.ts:106` closes `LIMITS = ['REPAIR_ROUNDS', 'TOOL_CALLS', 'TIMEOUT']`; `TELEMETRY_EVENTS` (`:139-284`) is a closed `as const satisfies Record<string, EventSpec>` catalog. `run.stopped_by_limit` accepts only `attributes: { limit: { kind: 'enum', values: LIMITS } }` (`:180-184`). `buildTelemetryEvent` (`:331-385`) drops unknown attributes via `sanitizeAttributes` and never throws. `AgentLimit` in `agent-loop.ts:54-55` includes `'SPEND_CAP'`, and `finish('SPEND_CAP')` (`:801-803`) calls `emitSpan('run.stopped_by_limit', { limit: 'SPEND_CAP' })`, which the catalog **silently drops** — the concrete D-C1-6 discrepancy (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:182(d)`).

### E2. Proposed exact change and compatibility impact

**Option 1 (`ENGINEERING DECISION`, recommended for C3):** extend the closed `LIMITS` enum at `event.ts:106` to:

```typescript
const LIMITS = [
  'REPAIR_ROUNDS', 'TOOL_CALLS', 'TIMEOUT', 'SPEND_CAP',
  'LEDGER_REJECTED', 'WORKER_FENCED',
] as const;
```

- `SPEND_CAP`: resolves D-C1-6 honestly by accepting the existing `AgentLimit` value already emitted by `agent-loop.ts:369-373`; **additive**, no existing event name or attribute removed; historical events remain valid; telemetry consumers that switch on `limit` must tolerate new enum values (documented compatibility impact).
- `LEDGER_REJECTED` / `WORKER_FENCED`: distinct, closed values for C3 durable-ledger refusals (`BudgetLimitError` / `WorkerFenceError`) so they are **not** misreported as `TOOL_CALLS` or `TIMEOUT` and never become arbitrary strings. Alternative: map durable rejections onto `TOOL_CALLS` / `TIMEOUT` / `REPAIR_ROUNDS` only, with no new enum values — simpler but loses the distinction between local limits and fencing failures.
- **Proposed ledger span events** from `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:110` (`budget.reservation.opened`, `budget.reservation.finalized`, `budget.reservation.expired`, `budget.window.opened`, `budget.window.closed`, `budget.window.expired`, `budget.limit_reached`) are **NOT** added in C3 unless the same governed `event.ts` change is explicitly approved: adding them requires closed `EventSpec` definitions and attribute allowlists (`identifier`/`enum`/`integer`), and telemetry remains evidence-only (the DB ledger is authoritative).

**Classification:** extending `LIMITS` with `SPEND_CAP` + the two ledger values is a **governed telemetry schema change** affecting `event.ts` and its closed-schema tests. Because `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:150,182` and `CANDIDATE-WORKFLOW-ARCHITECTURE-GATE.md:110` explicitly forbid silently changing `event.ts`, this exact change is `PRODUCT OWNER APPROVAL REQUIRED` (or explicit architecture-gate approval) before C3 edits `event.ts`. Until approved, C3 emits only existing catalog events; durable refusals map onto the existing `LIMITS` values with `AgentLimit` unchanged and D-C1-6 remains documented, not silently fixed.

---

## 9. F. Security and failure analysis

| # | Threat / failure | Enforcing layer | Required test |
|---|---|---|---|
| F1 | **Malicious interests** (prompt injection, names/emails, instructions to ignore rules) | `get_profile` returns only `interests`/`visitedPlaceIds`/caps, never names/emails (`get-profile.tool.ts:14-27,33-44`); registry argument schema (`registry.ts:180-279`); collection parser rejects unknown keys and non-grounded claims; `spend-cap.ts` unchanged | Fixture with adversarial interest string: no names/emails in prompt/tool data; invalid/extra output fields rejected; budget still enforced |
| F2 | **Model invents nonexistent `placeId`** | Backend grounding against `search_places` tool output + `isEligiblePlace` (`places.service.ts:206-211`); DB FK `CandidateItem.placeId -> Place` RESTRICT (`schema.prisma:792`) | Fixture emits unknown/ineligible `placeId` → `422 shortlist-invalid`, no `CandidateItem` rows committed |
| F3 | **Candidate identity substitution** (`candidateId` / `ordinal` / `scores` / `reasoning` / `selection` / `pinned` from client) | Strict DTO/response allowlist (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:128`); `candidateId = randomUUID()` server-minted; `@@unique([shortlistId, placeId])`, `@@unique([shortlistId, ordinal])` (`schema.prisma:794-795`) | Unknown-field rejection tests + duplicate `placeId`/`ordinal` rejection + server-minted UUID assertion |
| F4 | **Cross-user / cross-group shortlist access** | Owner-scoped queries `ownerId = authenticated userId`, uniform `404 shortlist-not-found`; active group membership verified server-side (`planning-run.service.ts:166-194`, `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:9,25`). Shortlists are owner-private even from group members (M5-B grants apply to Plans, not shortlists) | Two authenticated accounts (owner vs group member vs outsider): uniform `404` on GET/PATCH/confirm/schedule |
| F5 | **Budget bypass via retry / new `AgentLoop` invocation for same run** | `logicalRunId = PlanningRun.id` server-owned; `BudgetAccount` keyed by `logicalRunId` (`schema.prisma:802-820`); `getOrCreateAccount` is idempotent; `reserveToolCall` counts `toolCallsUsed + count(RESERVED) >= 12`; `incrementRepairRound` cumulative across stages/attempts; no reset on retry | Fixture two-stage + retry + simulated restart: 12th dispatch allowed, 13th refused; 3rd repair rejected unmutated; cumulative activeMs |
| F6 | **New `PlanningRun` to get a fresh budget** | Contract scope is one logical run (`docs/DECISIONS.md:46`); C3 does not police cross-run creation, and Product Owner approval is required if rate-limiting per user is desired (`PRODUCT OWNER APPROVAL REQUIRED` if that threat must be closed) | Documented residual risk; no test claiming prevention |
| F7 | **Concurrent workers on same run** | `BudgetAccount SELECT ... FOR UPDATE` serialization (`prisma-budget.persistence.ts:100-118`) + `@@unique([logicalRunId, stage, attempt, seq])` + `ExecutionAttempt` fencing; proven 27/27 PostgreSQL integration (`AI-LOG.md:2187`) | Two independent `PrismaClient` connections race for the 12th call and repair boundary → exactly one winner |
| F8 | **Stale worker finalization** | `finalizeReservation` requires `workerId` match to reservation + active `ExecutionAttempt` with unexpired lease (`prisma-budget.persistence.ts:381-406`); `WorkerFenceError` stops run | Expired-lease recovery then old-worker `finalizeReservation` → `WorkerFenceError`, counters unchanged |
| F9 | **Duplicate requests / same idempotency key** | C2-B `IdempotencyOperation` for repair identity (`schema.prisma:898-908`; `:547-559`); `IdempotencyRecord` for C4/C5 G6 claims (out of C3 scope) | Duplicate `operationId` returns `duplicate` with no counter mutation; distinct scopes independent |
| F10 | **Partial collection + scoring failure** | All-or-nothing `CandidateItem.createMany` inside transaction with state transition to `READY`; failures commit only `COLLECTION_FAILED` + ledger charges (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:77,89`) | Fixture fails scoring after 4 tool calls: no `CandidateItem` rows, 4 calls charged, `COLLECTION_FAILED` |
| F11 | **Candidate deletion / dataset change between collection and confirmation** | `CandidateItem.placeId -> Place` RESTRICT prevents silent deletion; eligibility frozen at generation time and provenance stored (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:169`); Save revalidates live authoritative data (contract invariant 6) | Delete referenced `Place` → RESTRICT error; dataset change after `READY` does not rewrite stored scores; Save-time revalidation remains C6/C9 |
| F12 | **Schedule generation before confirmation (H1)** | Collection schema forbids schedule fields; no `Plan`/`Schedule` created in C3; full non-bypassable `PlanDraftService.create` gate is C6 (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:58-66`) | Fixture attempts schedule JSON in collection output → rejected; C6 direct API bypass tests listed in §12 of workflow contract |
| F13 | **Legacy / CLI bypass paths** | Legacy `POST /planning-runs`, Manual mode, CLI, `eval.mjs` are explicitly preserved (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md:32-39`); they are **not** H1-compliant and cannot create confirmed shortlist Plans | Regression suites (C9): legacy 20/20 e2e, manual mode, CLI, eval BAR unchanged |
| F14 | **Observer tampering with budget** | `onToolCall`, `onRunLogged`, `buildRunLogEntry`, `TelemetryRecorder` are pure observers with thrown-error containment (`agent-loop.ts:341-347,729-752`; `run-log.ts:54-75`; `event.ts:331-385`) | Unit test: throwing observers + observer returning falsy counts do not change 12/2/90,000 enforcement |

---

## 10. Migration requirements

**None for C3.** C2-A (`20261223010000_travel_companions` + subsequent additive migrations) and C2-B (`20261226232000_detach_budget_account_shortlist_fk`, `20261226232500_budget_ledger_identity`) already provide `CandidateShortlist`, `CandidateItem`, `BudgetAccount`, `BudgetReservation`, `ExecutionWindow`, `ExecutionAttempt`, `IdempotencyOperation`, and `IdempotencyRecord` (`schema.prisma:730-935`; `AI-LOG.md:2182`). C3 is application/service/refactor code only. Any later telemetry catalog or pin-semantics change is governed separately. Do **not** edit committed migrations.

---

## 11. Test plan (C3 implementation acceptance evidence)

**Fixture-only unit tests (no real model calls, per `AGENTS.md` "Never call a real model in unit tests; use fixtures"):**
1. Collection lifecycle: tool subset selection, 8–12 grounded candidates, duplicate/ineligible/invented `placeId` rejection, deterministic server-assigned `candidateId`/`ordinal`, no schedule fields, shortfall `<8` and overflow `>12` fail-closed.
2. Scoring validation: integer `0..10` boundaries, decimal/string/null/out-of-range rejection with no clamping, exact active-member alias coverage, missing/extra reasoning rejection, bounded non-empty string + control-char check, no punctuation heuristic, provenance/contradiction grounding.
3. `BudgetLedger` adapter: every mapped C2-B call, `BudgetLimitError` → `TOOL_CALLS`/`TIMEOUT`, `WorkerFenceError` → stop, duplicate `operationId` repair replay, `actualMs <= reservedMs`.
4. `AgentLoop` ledger mode: **12-call / 2-repair / 90,000 ms cumulative across two simulated stages** (`COLLECTION` then `SCHEDULE`) with the same `logicalRunId`; human wait excluded (no `OPEN` window while `READY`/`CONFIRMED`); no 13th dispatch; `onToolCall`/`onRunLogged` throwing or reporting wrong counts never affect enforcement; legacy mode unchanged (all existing `agent-loop.spec.ts` and `agent-loop.telemetry.spec.ts` pass unchanged).
5. Failure/security fixtures: F1–F14 table above.

**PostgreSQL integration tests (extend the C2-B pattern with independent `PrismaClient` connections):**
6. Real row locks: concurrent 12th tool call and 3rd repair across stage attempts; stale worker finalization rejected; expired-lease conservative charging; crash simulation with `recoverExpiredLeases` then new worker; cumulative counters never reset; `CandidateItem` unique constraints and RESTRICT FK.
7. Compatibility: `prisma validate`, `npm run typecheck`, `npm run format:check`, `npm test`, `npx oxlint src/ test/`, and root `npm run lint` (note: `AI-LOG.md:2187` records a local Windows `tsgolint.exe` `errno -4094` environment failure for `--type-aware` mode; do not claim it passed unless it actually runs).

---

## 12. Compatibility plan

- **Unchanged:** `POST /api/v1/planning-runs`, `PlanningRunService.run`, `AgentModule` legacy `AGENT_LOOP_FOR` wiring, all seven tools and `ToolRegistry` allowlist, `buildDraftValidator`, `PlanDraftService`/`Save`, Manual mode, offline CLI (`agent-run.cli.ts`, `retrying-model.ts`), `travel-eval/eval.mjs`, existing `event.ts` catalog (until §E approval), `spend-cap.ts`, `run-log.ts`.
- **Additive:** `BudgetLedger` port + Prisma adapter, `AgentLoopOptions` optional fields, `ShortlistCollectionService` and collection/scoring parser + validator, stage-scoped prompt composition.
- **No schema/migration change** (§10). Legacy `AgentLoop` invocations that omit `budgetLedger` keep `AGENT_LIMITS` behavior verbatim.

---

## 13. Exact C3 acceptance criteria

C3 is accepted only when all of the following hold:
1. `AgentLoopOptions.initialBudget`, `AgentLoopOptions.budgetLedger`, and remaining-duration injection exist and drive `dispatchedCount` (`:912-914,923`), `repairRounds` (`:1079,1096`), and deadline checks (`:667-668,788,811-821`) from the same durable `BudgetAccount` state; **no local counter or `onToolCall`/`onRunLogged` observer is a second source of truth**.
2. 12 tool calls / 2 repair rounds / 90,000 ms active execution are cumulative across `COLLECTION` and `SCHEDULE` and across retries/restarts for one `logicalRunId`; human waiting time is excluded; **no 13th dispatch executes**.
3. Collection produces **8–12** server-identified, tool-grounded, eligible candidates with deterministic ordering; fewer than 8 fails closed (no silent relaxation); more than 12 is rejected; duplicate `placeId` and invented `placeId` are rejected.
4. Scoring enforces integer `0..10`, exact active-member coverage, bounded non-empty grounded reasoning with no clamping/fabrication and no brittle punctuation rule; hard eligibility and budget authority remain backend-owned.
5. Collection never constructs, returns, or persists a `Schedule`, `Plan`, `PlanRevision`, or `Publication`.
6. Stale/fenced workers cannot reserve, finalize, or charge another worker's ledger rows; expired leases fail closed conservatively via request-triggered recovery.
7. Timeout relationship obeys §D2 inequalities; documented honest limitation on remote provider execution/billing is present.
8. Telemetry catalog discipline is preserved: no arbitrary event strings; §E change only if explicitly approved.
9. All legacy/CLI/eval/manual paths remain green; no schema or migration edit; root checks run and reported honestly.

---

## 14. Explicit open decisions and required approvals

| ID | Decision | Classification | C3-safe default / gate |
|---|---|---|---|
| **A7** | < 8 eligible candidates fallback | `PRODUCT OWNER APPROVAL REQUIRED` | Fail closed `COLLECTION_FAILED` / `422 shortlist-invalid`; do not relax minimum |
| **A8** | > 12 available: model-bounded selection vs deterministic server ranking/capping | `ENGINEERING DECISION` for reject >12 in output; `PRODUCT OWNER APPROVAL REQUIRED` for server-side capping policy | Reject >12 model output; model selects via `search_places` filters |
| **D** | Exact `OPERATION_WINDOW_MS` (and `LEASE_MS`) | `PRODUCT OWNER APPROVAL REQUIRED` | Recommended 15,000 ms / 45,000 ms; inject approved constant; enforce §D2 inequalities |
| **D-C1-2** | Exact max reasoning length; strict semantic one-sentence gate vs quality review | `ENGINEERING DECISION` for bounded non-empty string + no punctuation heuristic; `PRODUCT OWNER APPROVAL REQUIRED` for exact length (240 rec.) and strict semantics | Prompt one sentence, validate shape/coverage/grounding only |
| **E / D-C1-6** | Extend closed `LIMITS` with `SPEND_CAP`, `LEDGER_REJECTED`, `WORKER_FENCED` (and optional ledger span events) | `PRODUCT OWNER APPROVAL REQUIRED` (governed `event.ts` change) | Emit only existing catalog events until approved |
| **D-C1-3** | TTL exact value | `PRODUCT OWNER APPROVAL REQUIRED` (24 h rec.) | C4/C5; no TTL logic in C3 |
| **D-C1-4** | Confirmation revocability | `PRODUCT OWNER APPROVAL REQUIRED` (`CONFIRMED` terminal rec.) | C5; no revocation in C3 |
| **D-C1-1** | Pin semantics (A/B/C) | `PRODUCT OWNER APPROVAL REQUIRED` (NOT APPROVED) | Boolean persistence only; no enforcement, no UI claim |
| **F6** | Per-user rate limiting / new-run budget abuse | `PRODUCT OWNER APPROVAL REQUIRED` if in scope | Out of C3 scope; documented residual risk |
| **RISK** | Exact post-crash actual time & remote provider execution/billing after client abort | `BLOCKED` (physically unobservable; accepted technical risk) | Conservative `reservedMs` charge; honest guarantee statement |

---

## 15. Suggested implementation sequence (C3-B, after this C3-A design gate)

1. **C3-1 — `BudgetLedger` port + adapter + `AgentLoopOptions` injection.** Add application-level `BudgetLedger` backed by `BudgetPersistenceRepository`; add optional `initialBudget`, `budgetLedger`, `remainingDurationMs`; replace local counter/deadline enforcement in ledger mode only. Fixture tests for cumulative 12/2/90,000 across two stages, human wait excluded, observer-only invariant, legacy compatibility. **No `event.ts` change until §E approval.**
2. **C3-2 — Collection and scoring domain.** Dedicated collection response parser/validator (schema, integer scores, active-member coverage, bounded reasoning, grounding, duplicate/size checks), tool-evidence provenance builder, `SYSTEM_PROMPT_COLLECTION`, stage-scoped tool restriction. Fixture tests for A1–A10 and B1–B9.
3. **C3-3 — `ShortlistCollectionService` orchestration.** `getOrCreateAccount` → `createAttempt` → `AgentLoop.run` → transactional `CandidateItem.createMany` + `COLLECTING → READY` / `COLLECTION_FAILED`; expose through `CandidateWorkflowModule` for C4 wiring (no HTTP controller in C3).
4. **C3-4 — PostgreSQL integration and verification.** Independent-connection concurrency tests, stale worker / expired lease / crash-recovery integration, full root check suite, AI-LOG evidence entry.
5. **Governed approvals before dependent tasks:** §E telemetry catalog change if desired; §14 product decisions A7/A8/D/D-C1-2 before any shortfall, window constant, or stricter reasoning semantics; D-C1-1/D-C1-3/D-C1-4 before C5/C7.

**STOP after C3-A. Do not implement C3 runtime code until this design gate is reviewed and approved.**
