# Candidate shortlist API contract (additive v1)

- **Contract status:** Frozen API surface for C2+; open decisions listed in `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md` §10
- **API version:** v1
- **Base path:** `/api/v1`
- **Authentication:** every endpoint requires `Authorization: Bearer <access-token>`; identity comes only from `request.user.userId`.
- **Common rules:** unknown body fields → `400 unknown-field`; all errors are RFC 9457 `application/problem+json` with `urn:ai-travel-planner:problems:<type>`; GET never mutates state; shortlists are owner-private and invisible to other group members before successful Save (M5-B grants apply to Plans, not shortlists).

## Operation overview

| # | Method & path | Actor | State transition |
|---|---|---|---|
| 1 | `POST /planning-runs/shortlists` | Authenticated active group member or individual | → `COLLECTING` → `READY` / `COLLECTION_FAILED` |
| 2 | `GET /planning-runs/:runId/shortlist` | Shortlist owner only | **None** |
| 3 | `PATCH /planning-runs/:runId/shortlist` | Shortlist owner only | `READY` → `READY` (`version++`) |
| 4 | `POST /planning-runs/:runId/shortlist/confirm` | Shortlist owner only | `READY` → `CONFIRMED` |
| 5 | `POST /planning-runs/:runId/schedule` | Shortlist owner only | `CONFIRMED` → `SCHEDULE_GENERATING` → `SCHEDULE_GENERATED` / `SCHEDULE_FAILED` |
| 6 | `GET /planning-runs/:runId/schedule` | Shortlist owner only | **None** |
| 7 | `POST /plans` *(existing; additive `shortlistRunId`)* | Authenticated; owner of bound shortlist when present | Binding check → revision 1 |
| 8 | `PATCH /plans/:planId` *(existing, unchanged)* | Plan owner or active M5-B editor | Revision n+1; binding immutable |
| 9 | `POST /plans/:planId/save` *(existing, unchanged)* | Plan owner + active group member | Publication |

---

## 1. `POST /planning-runs/shortlists` — create shortlist

- **Request DTO:** same allowlist as `POST /planning-runs` (`apps/api/src/agent/http/planning-run.request.ts:56-63,99-241`): `prompt` (required, ≤2000 chars), `date` (required `YYYY-MM-DD`), `hoursFrom`, `hoursTo`, `startingPoint` (required), `groupId?` (active membership checked), `amountVnd` (required without a group, because the budget rules cannot complete an individual schedule without it; rejected when `groupId` non-null).
- **Server-owned fields:** `runId = randomUUID()` (T-A8), `ownerId` from JWT, `groupId` verified, `shortlistId`, `stage`, `attempt`, `status`, `version`, ledger state. A client cannot supply any of them.
- **Response:** `201 Created`, `ETag: "shortlist-<uuid>"`, body `{ runId, shortlistId, status, stage, version, etag, shortlist: { candidates, count, serverItemScores? }, budget: { toolCallsUsed, executionMsUsed, repairRoundsUsed } }`. Each `CandidateItem` carries stable `candidateId`, `placeId`, `ordinal`, `selection`, `pinned`, `scores`, `reasoning`, `provenance`. `scores` is integer `0..10` per active member; reasoning is one sentence grounded in tool data (§7 of workflow contract).
- **Idempotency:** no client idempotency key; a new call always starts a new server-owned `runId` (same as legacy `POST /planning-runs`).
- **Errors:** `400 invalid-request-body/unknown-field/invalid-prompt/invalid-date/invalid-hours/invalid-group-id`, `401 unauthenticated`, `404 GROUP_NOT_FOUND` (uniform for unknown group or inactive membership), `422 shortlist-invalid` (fewer than 8 or more than 12 candidates, invalid score/reasoning coverage, ineligible or invented `placeId`), `409 shortlist-collection-failed` on retry exhaustion, `502 agent-run-failed` when provider fails with no usable shortlist.
- **Visibility:** owner only; no `Plan`, no `Schedule`, no `Publication` created.

## 2. `GET /planning-runs/:runId/shortlist` — retrieve shortlist

- **Actor:** owner only (`PlanningRun.ownerId === userId`). Non-owner or missing run → uniform `404 shortlist-not-found`.
- **Request:** none. **Response:** `200 OK` with `ETag: "shortlist-<uuid>"` and the shortlist view (including current `status`, `stage`, `version`, `selection`, `pinned`, scores/reasoning).
- **State transition:** **none (GET never mutates)**. No `READY → DECIDING`.
- **Errors:** `400 invalid-run-id`, `401 unauthenticated`, `404 shortlist-not-found`.
- **Visibility:** owner only.

## 3. `PATCH /planning-runs/:runId/shortlist` — remove / pin / restore

- **Actor:** owner only.
- **Request DTO:** `{ "operations": [{ "candidateId": "<uuid>", "action": "remove" | "pin" | "restore" }] }`. Unknown fields (including `placeId`, `scores`, `reasoning`, `ordinal`, `selection`, `pinned`, `confirmedAt`, `ownerId`, `groupId`) → `400 unknown-field`.
- **Server-owned fields:** `version`, `status`, `stage`, `attempt`, `ordinal`, `candidateId`, confirmation metadata. `pin` sets `pinned=true` (and implies selection); `remove` sets `selection=false`; `restore` sets `selection=true`. Pin semantics in schedule generation remain an **OPEN PRODUCT DECISION** (D-C1-1); this operation stores intent only.
- **Precondition:** `If-Match` mandatory strong ETag (`428 precondition-required` / `400 invalid-if-match` / `412 shortlist-version-conflict` with current `ETag`). `status` must be `READY` else `409 shortlist-state-conflict`.
- **Response:** `200 OK` with updated shortlist view and new `ETag` (`version++`).
- **Errors:** `400 invalid-request-body/unknown-field/invalid-shortlist-operation`, `401`, `404 shortlist-not-found`, `409 shortlist-state-conflict`, `412 shortlist-version-conflict`, `428`.
- **Visibility:** owner only.

## 4. `POST /planning-runs/:runId/shortlist/confirm` — Confirmation 1

- **Actor:** owner only.
- **Request DTO:** empty JSON object `{}`; any candidate/selection/pin/confirmation metadata field → `400 unknown-field`. Mandatory `If-Match` (strong ETag of the `READY` shortlist) + `Idempotency-Key` (printable ASCII 1–128).
- **Validation:** `status === 'READY'`; count of selected candidates within **8–12** after removals; exact active-member score/reasoning coverage; all selected `placeId`s eligible at generation time. **No `Schedule` is constructed by this command.**
- **Server-owned fields:** `confirmedAt`, `confirmedBy`, `status`, `version`.
- **Response:** `200 OK` with confirmed shortlist view, `ETag`, `Idempotency-Replayed: true` on replay; state → `CONFIRMED`.
- **Idempotency:** per workflow contract §5 (persisted response/resultRef, same-key replay, different-key `409 shortlist-already-confirmed`, concurrent same-key waits on row lock).
- **Errors:** `400 invalid-request-body/unknown-field/invalid-idempotency-key/invalid-if-match`, `401`, `404 shortlist-not-found`, `409 idempotency-key-reused/idempotency-request-in-progress/shortlist-already-confirmed/shortlist-state-conflict`, `412 shortlist-version-conflict`, `422 shortlist-invalid`, `428`.
- **Visibility:** owner only; still no group-visible schedule.

## 5. `POST /planning-runs/:runId/schedule` — Stage 2 schedule construction

- **Actor:** owner only. Gated on `status === 'CONFIRMED'`; otherwise `409 shortlist-not-confirmed`.
- **Request DTO:** empty JSON object `{}` + `Idempotency-Key`. Mandatory for idempotent replay; no client schedule fields accepted.
- **Execution:** runs Stage 2 of the **same shared budget ledger** (§8); produces a `Schedule` bound to the confirmed shortlist, then delegates to `PlanDraftService.create` with server-owned `shortlistRunId` (§3). Stage 2's internal validation does not replace Save validation.
- **Response:** `201 Created` with `planId`, `ETag` (revision 1), `Location: /api/v1/plans/{planId}`, and the `PlanDraftView` (plus budget usage summary). Same-key replay returns the stored `planId` with `Idempotency-Replayed: true`.
- **Idempotency:** per workflow contract §5; different key after success → `409 schedule-already-generated`; concurrent requests serialized by shortlist row lock and unique idempotency claim.
- **Errors:** `400 invalid-request-body/unknown-field/invalid-idempotency-key`, `401`, `404 shortlist-not-found`, `409 shortlist-not-confirmed/idempotency-key-reused/idempotency-request-in-progress/schedule-already-generated`, `409 schedule-generation-failed` (with remaining budget; retryable with same key), `502 agent-run-failed` when provider fails with no usable draft.
- **Visibility:** owner only (M5-B grants possible only after a Plan exists); no `Publication`.

## 6. `GET /planning-runs/:runId/schedule` — retrieve generated schedule

- **Actor:** owner only. **Response:** `200 OK` with the `PlanDraftView` (or `404 schedule-not-generated` before Stage 2 succeeds). `ETag` is the plan's current revision ETag. **State transition: none.**
- **Errors:** `400 invalid-run-id`, `401`, `404 shortlist-not-found/schedule-not-generated`.

## 7. `POST /plans` — additive binding field

- **Existing behavior unchanged** (`plans.controller.ts:93-121`, `plan-draft.request.ts:161-197`, `plan-draft.service.ts:168-236`): body allowlist `schedule`, `groupId`, `tripDate`, `hoursFrom`, `hoursTo`, `startingPoint`, `requestId`, `mode`; adds one optional field `shortlistRunId` (UUID) for the shortlist workflow.
- **Server-owned validation:** when `shortlistRunId` is present, `PlanDraftService.create` verifies the shortlist belongs to the authenticated user, matches `groupId`, and is `CONFIRMED` **inside the same transaction** that inserts `Plan` + `PlanRevision` 1. Otherwise `404 shortlist-not-found` / `409 shortlist-not-confirmed`. `ownerId`, `status`, `currentRevisionId`, `etag` always server-owned.
- **Response / ETag / errors:** unchanged `201 Created` + `ETag: "revision-<uuid>"`; additionally `409 shortlist-not-confirmed` for a bound unconfirmed shortlist. Manual mode and legacy unbound Agent calls (`shortlistRunId` omitted) behave exactly as today.

## 8. `PATCH /plans/:planId` — unchanged, binding preserved

- Body remains `{ "schedule": <Schedule> }` only (`plan-draft.request.ts:281-287`; `GET-PATCH-plans-planId-draft-sharing-contract.md:56`). `shortlistRunId` in body → `400 unknown-field`. Mandatory strong `If-Match`; stale → `412 plan-revision-conflict` with current `ETag`; M5-B shared editor authorization unchanged. The service/repository MUST NOT alter or clear `Plan.shortlistRunId`. Confirmation 2 edits occur here.

## 9. `POST /plans/:planId/save` — unchanged

- Governed entirely by `POST-plans-planId-save-contract.md`: owner + active member, empty body, `Idempotency-Key`, strong `If-Match`, `409 places-not-confirmed` for revision 1 (`plans.controller.ts:634-644`, implementation-added problem type not yet in that contract's error catalogue and not persisted for idempotent replay), authoritative `DefaultPlanValidator`, `422 budget-exceeded` / `422 plan-validation-failed`, immutable `Publication`. No shortlist state changes Save validation.

## 10. Error catalogue additive to existing contracts

| Status | `type` | `code` | Use |
|---|---|---|---|
| 400 | `invalid-run-id` | `INVALID_RUN_ID` | Malformed `runId` path parameter |
| 400 | `unknown-field` | `UNKNOWN_FIELD` | Client-supplied server-owned or disallowed field |
| 400 | `invalid-shortlist-operation` | `INVALID_SHORTLIST_OPERATION` | Bad operation action or unknown `candidateId` |
| 401 | `unauthenticated` | `UNAUTHENTICATED` | Missing/invalid token (existing filter `401`) |
| 404 | `shortlist-not-found` | `SHORTLIST_NOT_FOUND` | Absent/foreign run, or no shortlist on a legacy `PlanningRun`; uniform for unauthorized |
| 404 | `schedule-not-generated` | `SCHEDULE_NOT_GENERATED` | No generated `Plan` for this run |
| 409 | `shortlist-not-confirmed` | `SHORTLIST_NOT_CONFIRMED` | Schedule construction or bound `POST /plans` before confirmation |
| 409 | `shortlist-state-conflict` | `SHORTLIST_STATE_CONFLICT` | Operation not allowed in current state |
| 409 | `shortlist-already-confirmed` | `SHORTLIST_ALREADY_CONFIRMED` | Different key on already-confirmed shortlist |
| 409 | `schedule-already-generated` | `SCHEDULE_ALREADY_GENERATED` | Different key after successful generation |
| 409 | `schedule-generation-failed` | `SCHEDULE_GENERATION_FAILED` | Stage 2 failed; retryable with remaining budget |
| 409 | `shortlist-collection-failed` | `SHORTLIST_COLLECTION_FAILED` | Collection failed; retry requires new attempt |
| 409 | `idempotency-key-reused` / `idempotency-request-in-progress` | `IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_REQUEST_IN_PROGRESS` | Existing idempotency semantics (G6; Save controller pattern) |
| 412 | `shortlist-version-conflict` | `SHORTLIST_VERSION_CONFLICT` | Stale `If-Match`; current `ETag` returned |
| 422 | `shortlist-invalid` | `SHORTLIST_INVALID` | Candidate count 8–12, score/reasoning coverage, or eligibility violation |
| 428 | `precondition-required` | `PRECONDITION_REQUIRED` | Missing mandatory `If-Match` |
| 502 | `agent-run-failed` | `AGENT_RUN_FAILED` | Provider failure with no usable shortlist/draft |

Non-goal of this table: pin semantics in schedule generation (OPEN PRODUCT DECISION D-C1-1).
