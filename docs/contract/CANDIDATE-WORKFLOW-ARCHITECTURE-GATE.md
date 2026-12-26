# Pre-C2 architecture gate: persistent budget, recovery, and blocking decisions (T-A14)

- **Contract status:** Architecture decision record for C2; resolves D-C1-5 and classifies remaining persistence-blocking decisions
- **Date:** 2026-12-26
- **Relationship:** Refines `CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md` §§4–5, 7–11 and `CANDIDATE-SHORTLIST-API.md`. Does **not** approve C2 implementation; does **not** change runtime code, schema, migrations, or tests.
- **Decision labels:** FIXED REQUIREMENT / ENGINEERING DECISION / RECOMMENDATION / PRODUCT OWNER DECISION REQUIRED / UNRESOLVED TECHNICAL RISK.

---

## 1. Evidence checked against current source

All line references verified at start HEAD `484d5436ce63666c41af2e1bb73ed15ad893598b`:

| Area | Exact sources |
|---|---|
| Agent loop | `apps/api/src/agent/loop/agent-loop.ts:48-52` (`AGENT_LIMITS`), `:141-188` (`AgentLoopOptions`), `:299-331` (`withinDeadline`), `:356-391` (`recordTerminal`), `:663-784` (`run`/`finish`/`logged`), `:786-870` (model call), `:875-1019` (tool dispatch), `:1023-1113` (validation/repair) |
| Provider adapters | `apps/api/src/agent/port/model-provider.ts:83-138`, `gemini-model-provider.ts:104-111,146-157,311-379`, `deepseek-model-provider.ts:376-447`; `apps/api/package.json:36` (`@google/genai ^3.9.0`); `node_modules/@google/genai/dist/genai.d.ts:7579-7588,10022-10041,10105-10121`; `node_modules/@google/genai/dist/node/index.mjs:24702-24797,25017-25272,27208-27220,27545-27558,32929-32960` |
| Composition / outer timeout | `apps/api/src/agent/http/agent.module.ts:94-208`, `agent.composition.ts:639-663`, `planning-run.service.ts:164-269`, `planning-runs.controller.ts:26-43`; `apps/web/lib/constants.ts:60-79`, `apps/web/lib/api.ts:561-606` |
| Spend cap | `apps/api/src/observability/spend-cap.ts:1-28,37-58,88-109,119-130,134-149,159-245,254-260`; `agent-loop.ts:282,501-543,791-802,830-868` |
| Idempotency | `apps/api/src/plans/plans.controller.ts:275-357,359-388,408-551,560-581,908-913,936-948`; `apps/api/src/plans/repositories/in-memory/in-memory.store.ts:13-27,42-46`; `docs/DECISIONS.md:68` (G6) |
| DB tx / locks / integration | `apps/api/src/plans/repositories/prisma/prisma-plan.repository.ts:128-131,166-199,200-230,244-301`; `prisma-publication.repository.ts:19-27,73-102`; `prisma-planning-run.repository.ts:8,21-51`; `apps/api/src/groups/prisma-group.store.ts:190-248`; `apps/api/src/observability/prisma-stores.ts:189-247`; `apps/api/test/plans/concurrent-edit.integration-spec.ts:76-119`; `apps/api/test/plans/draft-sharing.integration-spec.ts:303-357`; `apps/api/test/groups/invite-acceptance.integration-spec.ts:106-187` (`pg_stat_activity` lock proof); `apps/api/test/observability/observability-storage.integration-spec.ts:264-380`; `apps/api/test/problem-reports/planning-run-ownership.integration-spec.ts:43-130`; `apps/api/test/support/integration-guard.ts:26-69` |
| Schedulers / telemetry | `.github/workflows/observability-evaluate.yml:31-34,44-47,59-64,89-100`; `apps/api/src/observability/config.ts:129-156`; `event.ts:106,180-184`; `sink.ts:8-123`; `telemetry.module.ts:34-49` |
| Contract / decisions | `docs/contract/CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md`, `CANDIDATE-SHORTLIST-API.md`, `docs/DECISIONS.md:46,48,58,68,106-114`, `AI-LOG.md:2064-2134`, `PA4.md:497-499` |

**Verified implementation facts that change C1 assumptions:**
1. **Idempotency on Save is in-memory and NOT G6-compliant.** `plans.controller.ts:546-550` writes `InMemoryStore.idempotencyRecords` (`in-memory.store.ts:13-27`) by non-atomic `Map.set` after a non-atomic re-read; there is no `INSERT … ON CONFLICT DO NOTHING`, no `FOR UPDATE`, no cross-process uniqueness, no short lease (24h `expiresAt`), and no persisted `failed-retryable` state. C1 §5 described G6/DB semantics that are **not present in the existing Save implementation**; shortlist idempotency must implement G6 with a **new relational table**, not reuse the Save mechanism.
2. **No in-process background worker or sweep exists.** Only request-time lazy expiry (`plans.controller.ts:421,500-502`, `groups/invites.service.ts:150`) and external GitHub Actions cron for observability. C1 §4.2/§8.2's "recovery sweep" must therefore be **request-triggered recovery** unless a new worker is explicitly approved.
3. **`@google/genai@3.9.0` abort is client-side only.** `genai.d.ts:7582-7587` states: "AbortSignal is a client-only operation. Using it to cancel an operation will not cancel the request in the service. You will still be charged usage for any applicable operations." SDK HTTP retries are **not enabled** (`retryOptions` undefined), but `automaticContinuation` defaults to `true` (`genai.d.ts:7745-7751`), so one `generateContent` may produce multiple per-attempt HTTP hops.
4. **`spend-cap.ts` is a process-local USD reservation ledger for model calls only** (`spend-cap.ts:22-28,159-164,254-260`), with no TTL, sweep, or crash recovery. It cannot serve as the tool-call/time/repair ledger.
5. **Durable SQL locking patterns already exist and are integration-tested** (`prisma-plan.repository.ts:244-301`, `prisma-group.store.ts:199-248`, `prisma-stores.ts:189-247`, `concurrent-edit.integration-spec.ts:76-119`, `invite-acceptance.integration-spec.ts:106-187`), so a relational reservation ledger is implementable with proven patterns.

---

## 2. D-C1-5 — Budget accounting contract

### 2.1 Scope and identities [FIXED REQUIREMENT]
- **One logical planning run** spans Stage 1 (`COLLECTION`) and Stage 2 (`SCHEDULE`); shared limits are **12 dispatched tool calls**, **90 seconds of active Agent execution**, and **2 repair rounds** (`docs/DECISIONS.md:46`; `agent-loop.ts:48-52`; `eval.mjs:17-25,438-442`). No reset between stages or attempts.
- **Human waiting time** (between shortlist generation, user edits/confirmation, and schedule generation; plus HTTP client idle time) is **excluded**.
- Failed, timed-out, malformed-argument, and interrupted **dispatched** calls consume a tool call (`docs/DECISIONS.md:46`; `agent-loop.ts:909-910,923,945-966,970`; `registry.ts:197-280`). Duplicate tool-call IDs within one model batch are rejected before dispatch with zero consumption (`agent-loop.ts:875-890`). **The 13th dispatched call must never execute.**
- **Identities:**
  - `logicalRunId` = server-minted `PlanningRun.id` (`randomUUID`, T-A8); never client-supplied.
  - `stage` ∈ `{COLLECTION, SCHEDULE}`; `attempt` = monotonic integer per stage, persisted on `CandidateShortlist`/`ExecutionAttempt`.
  - `reservationId` = `randomUUID()` PK on each durable reservation; unique business key `(logicalRunId, stage, attempt, seq)` with `seq` assigned from a row-locked counter.
  - `workerId` = server-minted UUID per process/worker attempt; stored on leases to fence abandoned workers.

### 2.2 Tool-call accounting [ENGINEERING DECISION]
**Atomic reservation before dispatch** (single PostgreSQL transaction, `SELECT ... FOR UPDATE` on the `BudgetAccount` row keyed by `logicalRunId`, following `prisma-plan.repository.ts:244-301`):
1. Run request-time lease recovery first (§2.6) so expired reservations are finalized before counting.
2. Read committed `toolCallsUsed`, `repairRoundsUsed`, `activeMsUsed`, and count `RESERVED` tool reservations for this `logicalRunId`.
3. If `toolCallsUsed + reservedToolCalls >= 12` → refuse dispatch, `finish('TOOL_CALLS')` with existing warning (`agent-loop.ts:767-769,912-914`). No tool executes.
4. Else `seq = account.nextToolSeq`, increment `nextToolSeq`, insert `BudgetReservation` with unique `(logicalRunId, stage, attempt, seq)`, `status = 'RESERVED'`, `workerId`, `leaseExpiresAt = now + LEASE_MS`, and consume `maxOperationMs` time reservation (§2.4). Commit **before** any tool execution; `dispatchedCount += 1` at `agent-loop.ts:923` is the single authoritative charging point (no second counting definition).

**Concurrent reservations:** row lock on `BudgetAccount` serializes all workers for a `logicalRunId`; `@@unique([logicalRunId, stage, attempt, seq])` plus `P2002` handling guards duplicate inserts. A duplicate `reservationId` or duplicate `(stage, attempt, seq)` is rejected (`P2002` → retry after re-read or fail-closed), never double-counted. A second worker can never observe `11` and both dispatch the 12th call.

**Finalization:** on settlement (ok, error, timeout, malformed args), in one transaction: lock `BudgetAccount`, lock the reservation `FOR UPDATE`, verify `status='RESERVED'` and `workerId` matches (fencing), transition to `FINALIZED` with `outcome`, increment `toolCallsUsed` if not already counted (reservations count once at creation or finalization — **chosen: count at reservation creation**, finalization records outcome only), settle active time (§2.4). A worker with a stolen/expired lease **cannot** finalize another worker's reservation (`409 lease-lost` → stop run).

**Orphan recovery and no 13th dispatch after crash:** because `toolCallsUsed + reservedToolCalls >= 12` counts `RESERVED` rows, an un-finalized reservation **remains charged** even after a crash. Request-time recovery transitions an expired `RESERVED` row to `FINALIZED` with `outcome = 'INTERRUPTED'` (fail-closed, matching D2 "failed and timed-out invocations count"). A process restart cannot release the consumed call; the 13th dispatch is impossible without violating the unique key and the locked counter.

**Transaction/isolation requirements:** `READ COMMITTED` with explicit row locks is sufficient because all mutations go through the `BudgetAccount` lock; unique constraints are the final backstop. All mutations must commit before side effects (tool/model dispatch) and must never hold a DB transaction open across a network call.

### 2.3 Repair-round accounting [ENGINEERING DECISION]
- **Authoritative point:** the existing repair increment at `agent-loop.ts:1096` (`repairRounds += 1`), mapped to a durable `BudgetAccount.repairRoundsUsed` increment **before** the repair prompt is appended/dispatched. The check at `:1079` (`repairRounds >= 2`) reads the cumulative persisted counter.
- **Both stages share one counter:** `logicalRunId`-keyed `BudgetAccount`; Stage 2 loads Stage 1's `repairRoundsUsed` at entry; no attempt or stage resets it.
- **Crash during repair:** if the crash occurs after the durable increment but before sending the repair prompt, the round is consumed (fail-closed). If it occurs before the increment commits, no repair was requested and the counter is unchanged. Recovery reads the durable counter, never an in-memory local.
- **Retries:** retrying a stage or generation request never resets `repairRoundsUsed`; exhausted budget returns `finish('REPAIR_ROUNDS')` with best draft and warning (`:1083-1093`).

### 2.4 Active execution-time accounting — analysis and decision [ENGINEERING DECISION + UNRESOLVED TECHNICAL RISK]

**Problem:** `withinDeadline` (`agent-loop.ts:299-331`) uses a process-local `setTimeout` and `this.now()`; `deadline = startedAt + 90_000` is a `run()` local (`:667-668`). Neither survives a process restart. `logged()` (`:709-764`) has no `try/finally`. Periodic checkpoints lose elapsed time between the last checkpoint and a crash.

**Four approaches evaluated:**

| Approach | Crash before op | Crash during op | Crash after op, before finalization | Provider timeout | Worker restart / duplicate / concurrent | Human wait | Clock changes | Verdict |
|---|---|---|---|---|---|---|---|---|
| **1. Durable start/end execution segments** | no charge | **unbounded unaccounted time** (segment end never written) | segment end missing → unaccounted | bounded by recorded segment | restart sees orphan open segment; cannot know duration | excluded by closing segment at stage end | wall-clock jump distorts | **Insufficient for a hard 90 s guarantee** |
| **2. Durable reservation of maximum execution time before each Agent operation** | charge 0 (operation not started) | **charged max operation window** (conservative) | charged max window until settle | window closed at timeout | unique reservation + fencing prevents duplicate; concurrent workers serialized by account lock | excluded (no reservation while waiting for human) | bounded by injected max window; monotonic clock recommended | **Strongest enforceable guarantee**, but conservative |
| **3. Conservative fail-closed accounting after interrupted operation** | charge 0 | charge `max(observed, remaining lease)` after lease expiry | charge full window | charge elapsed | restart runs recovery before reserving | excluded | requires trusted clock/lease | Subsumed by (2) |
| **4. Hybrid (recommended):** per-operation durable time reservation + finalization of actual `monotonic` duration + conservative charge of full reserved window on orphan/lease expiry | 0 | full reserved window charged (fail-closed) | full window unless worker settled with valid lease | actual elapsed settled | unique reservation, `workerId` fencing, account row lock | excluded (account `activeMsUsed` frozen during human wait) | `process.hrtime.bigint()`/`performance.now()` monotonic within process for actual; durable PostgreSQL `now()` for lease expiry and cross-restart anchoring; NTP skew remains an **UNRESOLVED TECHNICAL RISK** | **Recommended** |

**Selected design [ENGINEERING DECISION — Hybrid]:**
- `BudgetAccount.activeMsUsed` is the durable cumulative active execution time for the `logicalRunId`, never reset.
- Before each model call or tool dispatch, in the **same transaction** as the tool reservation, insert/update a durable `ExecutionWindow` (`status = 'OPEN'`, `reservedMs = min(remainingBudgetMs, OPERATION_WINDOW_MS)`, `startedAt = DB now()`, `workerId`, `leaseExpiresAt`). Remaining budget = `90_000 − activeMsUsed − sum(OPEN.reservedMs)`. If remaining ≤ 0 → `finish('TIMEOUT')`; no dispatch.
- `OPERATION_WINDOW_MS` is a **PRODUCT/ENGINEERING CONFIGURATION DECISION**: it must be ≥ the worst-case authorised provider request window (`timeoutMs` passed to `gemini-model-provider.ts:319-330`), otherwise an aborted remote call could be under-charged. With 90 s total and two stages, a small window (e.g. 10–15 s) gives fail-closed recovery with limitedconservative loss; the exact value is **RECOMMENDATION, not approved**.
- On settlement with valid lease: in one transaction set `ExecutionWindow.status = 'CLOSED'`, `actualMs` from monotonic clock, increment `activeMsUsed += min(actualMs, reservedMs)` (never exceed the reserved window), release unused reserved time. If `activeMsUsed >= 90_000` → no further operation.
- On crash: `ExecutionWindow` stays `OPEN`. Request-time recovery after `leaseExpiresAt` sets `status = 'EXPIRED'`, charges `activeMsUsed += reservedMs` (full reserved window — conservative fail-closed), and fails the affected attempt (`COLLECTION_FAILED` / `SCHEDULE_FAILED`). **No worker restart can reset or release that charge.**
- Human wait: between `READY` and `CONFIRMED`, all windows are `CLOSED`; `activeMsUsed` is frozen, so waiting does not consume budget.
- **Honest guarantee statement [UNRESOLVED TECHNICAL RISK]:** This design enforces a **hard local cap of 90 seconds of durably accounted active Agent execution**, plus conservative charging of the reserved operation window on crash. It **cannot** prove exact actual elapsed execution time after a crash (only a conservative upper charge), and it **cannot** observe or terminate remote provider execution after client abort. A process-local `setTimeout` alone is **not** evidence of a cross-restart 90-second limit, and periodic checkpoints alone are **not** sufficient. Exact accounting of actual elapsed time across an arbitrary crash is impossible with the current architecture; the conservative reservation design is the strongest honest implementable guarantee. No claim of exact 90-second wall-clock enforcement across stages is made.

**Distinction of time quantities:**
| Quantity | Meaning |
|---|---|
| Actual elapsed execution time | Monotonic duration of a settled operation; exactly known only if the worker survives to finalize |
| Conservatively charged execution time | Full `reservedMs` charged for an orphan/expired window; over-charges unused reservation |
| Reserved but unused time | `reservedMs − actualMs`, released only on valid-lease finalization |
| Unaccounted time after a crash | **Zero** under this design (bounded by `reservedMs`, which is charged in full); exact actual time remains unknowable |

### 2.5 Provider timeout and cancellation [FIXED REQUIREMENT + UNRESOLVED TECHNICAL RISK]
**Verified SDK behavior:** `@google/genai@3.9.0` (`apps/api/package.json:36`) is constructed with `{ apiKey }` only (`gemini-model-provider.ts:146-157`). `complete()` passes `config.abortSignal` and `config.httpOptions.timeout = Math.max(request.timeoutMs, 1)` (`:319-342`), where `timeoutMs = deadline - now` (`agent-loop.ts:810-820`). SDK combines both into a per-attempt `AbortController` passed to `fetch` (`node/index.mjs:24747-24782,25189-25246`). `httpOptions.timeout` also sets `X-Server-Timeout` (`:25270`). SDK retries exist (`DEFAULT_RETRY_ATTEMPTS = 5`, `:24784-24797`) but are **disabled** because `retryOptions` is undefined; `automaticContinuation` defaults to `true` (`genai.d.ts:7745-7751`), so multiple HTTP hops are possible, each with a per-attempt timeout while the adapter's outer `controller` bounds the whole call. `withinDeadline` aborts `runController` on timeout and `logged()` aborts on every exit (`agent-loop.ts:299-331,709-712`); both `TIMEOUT` and `cancelled` map to `finish('TIMEOUT')` (`:829-843`). Web aborts at 95 s (`90 + 5`, `apps/web/lib/api.ts:579-598`).

**Limitations [UNRESOLVED TECHNICAL RISK]:**
- `genai.d.ts:7582-7587` explicitly states abort is **client-only**: it does not cancel the remote operation and usage may still be billed. Remote provider execution after local abort is **not observable or terminable** by this application.
- Therefore: **local Agent execution budget** (12 calls / 90 s accounted active / 2 repairs) is enforceable; **provider request timeout** bounds local `fetch` and signals the server; **remote provider execution** may continue and incur cost beyond the local budget. Automatic continuation may issue multiple billed hops within one logical model call.
- **Retries:** the adapter performs no SDK HTTP retries; any future retry wrapper must be charged to the same logical budget, never run outside it. Loop repair rounds are already cumulative (§2.3).
- **Fencing:** `workerId` on `BudgetReservation`/`ExecutionWindow`/`ExecutionAttempt` plus `leaseExpiresAt` means an abandoned or timed-out worker cannot finalize another worker's reservation or window; a stale finalization returns `409 lease-lost` and stops the run.

### 2.6 Recovery, remaining budget, and observability [ENGINEERING DECISION]
- **Recovery trigger:** no background worker exists (§1). Recovery is **request-time / idempotent-by-construction**: before any shortlist creation, confirmation, schedule generation, or reservation, run `recoverExpired(logicalRunId)` in one transaction: expire `RESERVED` tool reservations past lease (increment `toolCallsUsed`, set `outcome='INTERRUPTED'`), charge `OPEN` execution windows past lease (`activeMsUsed += reservedMs`, set `EXPIRED`), expire `in-progress` idempotency records past lease (set `failed-retryable` or replay if `resultRef` committed), and transition `COLLECTING`/`SCHEDULE_GENERATING` attempts to `COLLECTION_FAILED`/`SCHEDULE_FAILED`. GET routes remain pure reads and do **not** trigger recovery.
- **Remaining-budget calculation:** `remainingToolCalls = 12 − (toolCallsUsed + count(RESERVED))`; `remainingActiveMs = 90_000 − (activeMsUsed + sum(OPEN.reservedMs))`; `remainingRepairs = 2 − repairRoundsUsed`. All three read from locked `BudgetAccount` + active rows; a zero/negative remaining fails closed before dispatch.
- **Fail-open vs fail-closed:** every ambiguous state (lease expiry, provider timeout, crash, DB error while reserving, duplicate key) is **fail-closed**: consume the reservation/window and stop the run with `incomplete` + warning; never guess budget availability.
- **Observability events [RECOMMENDATION]:** add to `event.ts` closed catalog (governed change): `budget.reservation.opened`, `budget.reservation.finalized`, `budget.reservation.expired`, `budget.window.opened`, `budget.window.closed`, `budget.window.expired`, `budget.limit_reached`, with attributes `{logicalRunId, stage, attempt, workerId, reservationId, outcome, remainingToolCalls, remainingActiveMs, remainingRepairs}`. Telemetry is evidence only (`sink.ts:8-21`, `86-123` drops past 1000 pending and swallows write errors); the **database ledger is authoritative**, never the telemetry log. Extending `event.ts:106` `LIMITS` to include `SPEND_CAP` is a separate governed decision (D-C1-6), not silently changed here.
- **Testable invariants:** (I1) `toolCallsUsed + count(RESERVED) ≤ 12` at all times; (I2) no tool is dispatched without a committed `RESERVED` row with matching `workerId`; (I3) `activeMsUsed + sum(OPEN.reservedMs) ≤ 90_000` at all times; (I4) `repairRoundsUsed ≤ 2` cumulative; (I5) expired leases charge conservatively and cannot be released by a restarted worker; (I6) human wait does not change `activeMsUsed`; (I7) duplicate/conflicting requests cannot finalize another worker's reservation; (I8) legacy runs and `PlanningRun` ownership unchanged.

---

## 3. Other persistence-blocking decisions

### 3.1 D-C1-3 — Shortlist expiry TTL [PRODUCT OWNER DECISION REQUIRED / RECOMMENDATION]
- **Is expiry needed [ENGINEERING DECISION]:** yes, to bound abandoned `COLLECTING`/`READY` rows and prevent stale shortlists from lingering indefinitely; retention is **audit-preserving**, not deletion.
- **When TTL starts [RECOMMENDATION]:** at `CandidateShortlist.createdAt`; human waiting time **counts toward shortlist expiry** (it does not count toward the 90 s Agent budget). A generated shortlist (`SCHEDULE_GENERATED`) and confirmed-but-generating shortlist (`CONFIRMED`/`SCHEDULE_GENERATING`) are **not expired** while generation is active; once `SCHEDULE_GENERATED`, expiry is irrelevant to the shortlist lifecycle (draft retention follows existing `Plan` lifecycle).
- **Concrete TTL value [PRODUCT OWNER DECISION REQUIRED]:** recommended **24 hours** from `createdAt` for unconfirmed `READY` shortlists, matching the existing 24 h idempotency expiration (`plans.controller.ts:371,550,909`). **Not approved** — Product Owner must confirm the value (or decide no TTL).
- **Race with confirmation/generation [ENGINEERING DECISION]:** TTL check and state transition happen inside the shortlist `SELECT ... FOR UPDATE` transaction; a confirmation that commits before `expiresAt` wins; a confirmation arriving after expiry gets `409 shortlist-state-conflict`. An in-flight `SCHEDULE_GENERATING` is never expired.
- **Background worker [ENGINEERING DECISION]:** **not required**; lazy request-time expiry (consistent with `plans.controller.ts:421,500-502`) is sufficient. Expired rows remain `EXPIRED` and auditable; no hard delete.

### 3.2 D-C1-4 — Confirmation revocability [ENGINEERING DECISION + RECOMMENDATION]
- **Recommendation:** `CONFIRMED` is **terminal**; no revocation endpoint; to change the candidate set the user starts a new shortlist run. **Label: RECOMMENDATION (not a Product Owner decision).**
- **Justification:** revocation after Stage 2 begins creates idempotency, budget, and H1 races (in-flight generation could create a bound `Plan` after revocation; persisted `Idempotency-Key` results would need invalidation). Terminal confirmation is the smallest behavior consistent with brief/PA#6 two confirmations and preserves T-A8/T-A9 history.
- **If revocation is ever approved [ENGINEERING DECISION]:** allowed **only** in `CONFIRMED` before `SCHEDULE_GENERATING`, serialized on the shortlist row lock together with confirmation and generation; must fence in-flight workers via lease/`workerId`, invalidate idempotency records for that run, and never mutate a generated `Plan`/`Publication`. Until approved, do not implement revocation.

### 3.3 D-C1-2 — Reasoning validation [ENGINEERING DECISION]
- **Accepted data type:** non-empty `string` per active member per candidate, trimmed length **1..240 characters** (RECOMMENDATION; exact max to be confirmed with Product Owner). No arrays, objects, `null`, or client-supplied reasoning.
- **Deterministic backend checks:** type, non-empty after trim, max length, Unicode well-formedness (no control characters), exact active-member coverage, and grounding by checked eligible `placeId` + tool-provided facts. **No punctuation-based "one sentence" proof** — counting `.`/`!`/`?` is brittle (abbreviations, decimals, quoted text) and does not establish semantic sentence count.
- **Multiple sentences:** **discouraged, not deterministically rejected**; a single-sentence requirement is a **model-quality evaluation criterion** checked via prompt + human/live-model review, not a backend correctness gate. No silent rewrite or substitution of model reasoning; invalid shape/coverage is a schema violation consuming shared budget.

### 3.4 D-C1-1 — Pin semantics [PRODUCT OWNER DECISION REQUIRED — UNCHANGED]
Pin remains **NOT APPROVED**. Persistence may store a boolean `pinned` flag only; no hard schedule-inclusion rule; no UI claim that pin guarantees inclusion; no validator modification; no pin enforcement in schedule generation. This does **not** block C2-A or C2-B; it gates only C5 pin enforcement and C7 UI wording.

---

## 4. Conceptual persistence design input for C2

All additive; no destructive changes; preserve T-A8 `PlanningRun` ownership (`planning-run.repository.ts:8,21-51`; `planning-run-ownership.integration-spec.ts:43-130`) and T-A9 historical report integrity. Latest migration `20261223010000_travel_companions` (16 migrations).

| Entity | Purpose & identity | Keys / constraints / indexes | Transactional invariants | Deletion / retention & ownership |
|---|---|---|---|---|
| `CandidateShortlist` | One shortlist per logical run; state, version, confirmation, expiry | PK `id`; `@@unique([runId])`; FK `runId→PlanningRun` (CASCADE on run deletion, optional — **IMPLEMENTATION CHOICE**); `ownerId`, `groupId?`, `status`, `stage`, `version Int`, `confirmedAt?`, `confirmedBy?`, `expiresAt?`, timestamps; `@@index([ownerId, createdAt])`, `@@index([status, expiresAt])` | State transitions under `SELECT ... FOR UPDATE`; monotonic `version` for `If-Match`; `ownerId`/`groupId` derived from `PlanningRun` + verified active membership | Audit-preserving; no hard delete on expiry or membership loss; commands require `ownerId === userId` (uniform `404`) |
| `CandidateItem` | 8–12 stable candidates with scores/reasoning/selection/pin | PK `candidateId` UUID; FK `shortlistId→CandidateShortlist` CASCADE; FK `placeId→Place` RESTRICT; `ordinal Int`, `scores Json`, `reasoning Json`, `selection Bool`, `pinned Bool`, `provenance Json`; `@@unique([shortlistId, placeId])`, `@@unique([shortlistId, ordinal])`, `@@index([shortlistId, selection])` | `ordinal` immutable once `READY`; client cannot write `candidateId`/`placeId`/`scores`/`reasoning` | Cascade with shortlist; JSON vs relational per-member table is **IMPLEMENTATION CHOICE** |
| `Plan.shortlistRunId` | H1 binding | Additive nullable FK→`PlanningRun` SET NULL; `@@index([shortlistRunId])` | Non-null only for shortlist-workflow Plans; checked in `PlanDraftService.create` under transaction; immutable after creation | Never deleted by shortlist expiry; legacy rows `NULL` remain valid |
| `BudgetAccount` | Durable cumulative counters + fencing | PK `logicalRunId` (= `PlanningRun.id`); `toolCallsUsed`, `repairRoundsUsed`, `activeMsUsed`, `nextToolSeq`, `nextWindowSeq`, `status`, `updatedAt` | All mutations under `SELECT ... FOR UPDATE` on this row; `toolCallsUsed + RESERVED ≤ 12`, `activeMsUsed + OPEN≤ 90_000`, `repairRoundsUsed ≤ 2` | Retained with run for audit; never reset on retry/restart |
| `BudgetReservation` | Atomic tool-call reservation & outcome | PK `reservationId` UUID; FK `logicalRunId→BudgetAccount`; `stage`, `attempt`, `seq Int`, `workerId`, `status` (`RESERVED`/`FINALIZED`), `outcome`, `leaseExpiresAt`, timestamps; `@@unique([logicalRunId, stage, attempt, seq])`, `@@index([logicalRunId, status, leaseExpiresAt])` | Insert before dispatch in account transaction; finalization requires `workerId` match; expired `RESERVED` → `FINALIZED(INTERRUPTED)` fail-closed | Audit-preserving; consumed calls never released |
| `ExecutionWindow` | Durable active-time reservation | PK `id` UUID; FK `logicalRunId→BudgetAccount`; `stage`, `attempt`, `seq Int`, `workerId`, `reservedMs`, `actualMs?`, `status` (`OPEN`/`CLOSED`/`EXPIRED`), `leaseExpiresAt`, timestamps; `@@unique([logicalRunId, stage, attempt, seq])`, `@@index([logicalRunId, status, leaseExpiresAt])` | Open before model/tool dispatch; close with actual ≤ reserved on valid lease; expire charging full `reservedMs` | Audit-preserving; human gap has no `OPEN` window |
| `ExecutionAttempt` | Stage/worker lease fencing | PK `id` UUID; FK `logicalRunId→BudgetAccount`; `stage`, `attempt`, `workerId`, `status`, `idempotencyKeyRef?`, `leaseExpiresAt`, timestamps; `@@unique([logicalRunId, stage, attempt])` | State + attempt monotonic; stale `workerId` cannot finalize reservation or transition shortlist | Audit-preserving |
| `IdempotencyRecord` | Confirmation & schedule replay | PK `scope` = `JSON.stringify([ownerUserId, endpoint, idempotencyKey])` (no separate `ON CONFLICT` ambiguity); `fingerprint`, `status` (`in-progress`/`completed`/`failed-retryable`), `responseStatus?`, `responseBody Json?`, `resultRef?`, `leaseExpiresAt`, timestamps; `@@index([status, leaseExpiresAt])` | G6 claim `INSERT … ON CONFLICT DO NOTHING` + `FOR UPDATE`; persisted response/resultRef enables replay after timeout/crash; selected deterministic errors recomputed, not replayed | Audit-preserving; **new relational table**, does not reuse in-memory Save store |

**Mandatory constraints** vs **recommended indexes** vs **implementation choices** are separated above. Per-member `scores`/`reasoning` JSON shape and CASCADE/SET NULL choices remain open C2-A decisions; no pin semantic is encoded.

---

## 5. Revised C2–C10 implementation plan

**Verdict basis:** D-C1-5 is now resolved at the semantics level, but the ledger requires an `AgentLoop` refactor and durable active-time accounting that cannot be proven until C2-B/C3 are implemented and tested. Schema-only work (C2-A) has no unresolved blocking decision except pin-independent storage shape choices; it must not encode unproven accounting.

1. **C2-A — Additive schema & repositories (RECOMMENDED FIRST CODE TASK).** Depends: C1 + T-A14. Scope: additive migration for `CandidateShortlist`, `CandidateItem`, `Plan.shortlistRunId`, `BudgetAccount`, `BudgetReservation`, `ExecutionWindow`, `ExecutionAttempt`, `IdempotencyRecord`; repository interfaces + Prisma/in-memory implementations; lazy recovery helper contracts. **Acceptance:** migration applies cleanly on PostgreSQL; legacy `PlanningRun`/`Plan`/`Publication` rows and T-A8 ownership tests pass; unique constraints and row-lock contracts proven by integration tests (`FOR UPDATE` + `P2002`); no budget accounting behavior implemented yet; no pin semantics encoded. Non-goal: `AgentLoop` integration, endpoints, UI.
2. **C2-B — Persistent budget ledger implementation.** Depends: C2-A. Scope: `BudgetLedger` port with atomic reservation/finalization, execution windows, lease recovery, idempotency G6 persistence, observability events. **Acceptance:** invariants I1–I8 proven in PostgreSQL concurrency + simulated-crash tests; fail-closed on lease expiry; no second counting definition; proves conservative 90 s accounting. Non-goal: shortlist collection or endpoints.
3. **C3 — Collection/scoring + `AgentLoop` ledger integration.** Depends: C2-B. Scope: injectable `initialBudget`/`budgetLedger` + remaining-duration injection at `agent-loop.ts:923,1096,810-820`; shortlist candidate collection and score/reasoning validation (§3.3). **Acceptance:** fixture tests prove 12-call/90-s/2-repair cumulative across two stages, human wait excluded, no 13th dispatch; **honest guarantee** recorded (exact actual time after crash unknowable; remote provider execution unobservable).
4. **C4 — Shortlist API and authorization.** Depends: C2-A, C3. Scope: `POST /planning-runs/shortlists`, `GET .../shortlist`, owner-only uniform `404`, ETag. Exit: E2E privacy/authorization/unknown-field tests.
5. **C5 — Remove/pin/restore and Confirmation 1.** Depends: C4. Scope: `PATCH .../shortlist`, `POST .../confirm`, state machine, G6 idempotency. **Pin enforcement in schedule generation gated on D-C1-1 Product Owner approval**; persistence of `pinned` flag only. Exit: E2E remove/pin reload, confirm idempotency/concurrency, stale ETag.
6. **C6 — Schedule construction and H1 gate.** Depends: C5, C2-B. Scope: `POST .../schedule` delegating to `PlanDraftService.create`; `shortlistRunId` allowlist + confirmation check; `PATCH` binding preservation. Exit: direct API bypass tests (`CANDIDATE-SHORTLIST-WORKFLOW-CONTRACT.md` §12).
7. **C7 — Frontend shortlist UI.** Depends: C4–C6 + D-C1-1 (wording). Scope: remove/pin/confirm screen, no schedule before confirm. Exit: frontend tests.
8. **C8 — F4/F5/F6 integration.** Depends: C7. Scope: wire two-stage flow; Save validator authoritative. Exit: root `npm run lint`, `format:check`, `typecheck`, `npm test`.
9. **C9 — Legacy/manual/CLI/eval compatibility.** Depends: C6–C8. Scope: regression of unchanged paths. Exit: legacy E2E, manual mode, CLI, `eval.mjs` green.
10. **C10 — PostgreSQL and two-account browser verification.** Depends: C9. Scope: row-lock + crash-recovery integration, PA#6 main flow demo, fixture vs live-model evidence separation. Exit: PostgreSQL integration green + two-account browser check.

---

## 6. Decision summary register

| ID | Decision | Label |
|---|---|---|
| D-C1-5 | Hybrid durable per-operation time reservation + conservative fail-closed expiry; relational reservations/windows/account; `workerId` fencing; request-time recovery; 12/90/2 cumulative across both stages, human wait excluded | **ENGINEERING DECISION** (exact actual time after crash unknowable → **UNRESOLVED TECHNICAL RISK**; remote provider execution unobservable → **UNRESOLVED TECHNICAL RISK**) |
| D-C1-3 | 24 h from `createdAt` recommended, lazy request-time expiry, audit-preserving | TTL need/mechanics **ENGINEERING DECISION**; exact value **PRODUCT OWNER DECISION REQUIRED** |
| D-C1-4 | `CONFIRMED` terminal, no revocation | **RECOMMENDATION** (not Product Owner approved); revocation rules if later approved **ENGINEERING DECISION** |
| D-C1-2 | Trimmed non-empty string 1..240, deterministic shape/coverage/grounding; multiple sentences discouraged not rejected; semantic sentence count = model-quality evaluation | **ENGINEERING DECISION** with exact max length **RECOMMENDATION** |
| D-C1-1 | Pin semantics unchanged, `pinned` flag only, no enforcement | **PRODUCT OWNER DECISION REQUIRED** (NOT APPROVED) |
| OPERATION_WINDOW_MS | Per-operation conservative time reservation bound | **RECOMMENDATION** (C2-B engineering decision, must be ≥ SDK provider timeout) |
| D-C1-6 | Existing doc/telemetry discrepancies remain; Save idempotency is in-memory, not G6 | **UNRESOLVED TECHNICAL RISK** / documented discrepancy |
