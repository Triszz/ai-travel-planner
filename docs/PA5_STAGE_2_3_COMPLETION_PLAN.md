# PA#5 Stage 2 and Stage 3 completion plan

Audit date: 2026-12-20. Branch `pa5-final-build`, HEAD `75d9786`.
This document is an audit and a backlog. No application code was changed to
produce it.

## 1. Executive summary

Stage 2 (product features and manual mode) is roughly half built. Groups with
caps works and is tested, both planning modes now work end to end in a real
browser, and the place detail page is real. Four of the ten product scope parts
have no implementation at all (your places, problem reports, posts, travel
companions), and two more are partially implemented (profile/interests,
collaborative editing).

Stage 3 (observability) is in much better shape. Logs, redaction, run
correlation, the metric aggregator, the dashboard, the SLO, the evaluator, the
lease, the PostgreSQL store, the alert rule and the operator access control all
exist and are tested locally and against disposable PostgreSQL. What is missing
is not code but _production proof_: nothing in this repository shows a scheduled
evaluation running against the deployment, or an alert firing and being
delivered there. Model cost is deliberately not computed, because no reviewed
price table exists.

The single most important distinction in this audit:

| Thing                                   | Exists?                 | Evidence                                                            |
| --------------------------------------- | ----------------------- | ------------------------------------------------------------------- |
| An alert _rule_                         | Yes                     | `apps/api/src/observability/alerting.ts`, unit tests                |
| An _evaluator_ that can run             | Yes                     | `alert.cli.ts`, `evaluator.ts`, workflow file                       |
| An evaluator running _in production_    | Not verified            | No production run or `source: "production"` alert entry in the repo |
| An alert _condition_ firing             | Only in rehearsal/tests | `source: "rehearsal"` entries, integration tests                    |
| A notification _delivered and recorded_ | Not verified            | No delivery record exists in the repository                         |

## 2. Stage 2 feature status matrix

Status vocabulary: DONE (works end to end and is tested), PARTIAL (something
real exists but a rubric walkthrough step would fail), MISSING (no
implementation found), NOT VERIFIED (cannot be checked safely from here).
"Browser E2E" means driven in a real browser, not a unit test.

| #   | Feature                                                                   | Status  | Key files / routes                                                                                                    | Tests                                                       | Browser E2E         | Missing behaviour and acceptance criteria                                                                                                                                                                                                                                       | Priority    |
| --- | ------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| A1  | Places and place details                                                  | PARTIAL | `apps/web/app/places/[placeId]/page.tsx`, `apps/api/src/places`                                                       | API place tests green                                       | No                  | Description, image, opening hours and menu render; **no map on the detail page**. Done when the detail page shows a map of the place and a test asserts it.                                                                                                                     | P1          |
| A2  | Accounts, profile and interests                                           | DONE    | `apps/api/src/auth/auth.controller.ts` (`POST register`, `POST login`), `apps/api/src/profile` (`GET`/`PATCH /me/profile`), `apps/web/app/login`, `apps/web/app/register`, `apps/web/app/profile` | Executed: auth tests green; `profile.e2e-spec.ts` 7/7; `profile.validation.spec.ts` 9/9; web `profile-form.test.mjs` 6/6 | No                  | Interests are stored in `MemberProfile` and read by the agent's `get_profile` tool. The member is taken from the verified token, so there is no user id to tamper with, and the table holds no name, email or credential.                                     | P0          |
| A3  | Your places (want-to-go, check-in, visit map, review only after check-in) | DONE locally | `apps/api/src/saved-places`, `apps/api/src/check-ins`, `apps/web/app/places/{mine,visits}` | Executed: 19 service tests, 21 E2E cases (two accounts), 9 PostgreSQL integration tests, 20 web tests | **Yes** (local) | All four behaviours work and the API refuses a review without a check-in. Deployment walkthrough pending. | P1 (verify) |
| A4  | Groups, invitations, member caps                                          | DONE    | `apps/api/src/groups/*`, `apps/web/app/groups/join/page.tsx`, `CapForm`                                               | `caps.e2e-spec.ts` (16 tests) green                         | No                  | Invite by link, group total and per-member caps work and are tested. Remaining gap is a browser walkthrough and a deployment re-check, not code.                                                                                                                                | P0 (verify) |
| A5  | Weather and holidays                                                      | PARTIAL | `apps/api/src/agent/domain/weather.ts`, `get-weather.tool.ts`                                                         | V5 rain rule cases green                                    | No                  | Weather is used by the agent. A holiday is only a field carried on the weather value, with no evidence of holiday-aware planning. Done when a holiday request changes the schedule and a test proves it.                                                                        | P1          |
| A6  | Agent mode                                                                | DONE    | `apps/web/app/plan/*`, `apps/api/src/agent/*`                                                                         | API + web suites green                                      | **Yes** (Phase 3.4) | Full flow: prompt, model loop, candidates, review, Save, publication `f5962361…`.                                                                                                                                                                                               | P0          |
| A7  | Manual mode                                                               | DONE    | `apps/web/app/plan/manual/*`, `components/travel/manual-planner.tsx`, `lib/manual-mode.ts`                            | `manual-mode.e2e-spec.ts` MM-E2E-01..08                     | **Yes** (Phase 3.4) | Full flow: group, date, hand-added stops, review, Save, publication `2185a051…`. Three web defects were fixed to get there.                                                                                                                                                     | P0          |
| A8  | Collaborative editing, concurrent updates                                 | PARTIAL | `apps/web/app/plan/actions.ts`, `apps/api/src/plans/plans.controller.ts`                                              | `draft-lifecycle.e2e-spec.ts` D-11/D-12/D-14, M6-SAVE-STALE | No                  | Optimistic locking is sound (`If-Match`, strong ETag, 412 names the current ETag). But **only the plan owner may edit**, so the rubric's "two accounts edit one schedule" cannot be performed. Done when a second group member can edit and a two-account conflict test passes. | P0          |
| A9  | Problem reports                                                           | PARTIAL | `apps/api/src/problem-reports`, `apps/web/app/problem-reports`, form on the place detail and candidate pages | Executed: `problem-reports.e2e-spec.ts` 14/14, `problem-reports.service.spec.ts` 9/9, PostgreSQL `problem-report-persistence.integration-spec.ts` 6/6, web `problem-report-form.test.mjs` 8/8 | **Yes** (local) | Four categories, listing, place link and run correlation exist (Stage 2.6). Still open: the deployment walkthrough, and the run-log link leads to the operator-only observability page, so a member without the operator role is refused. | P1          |
| A10 | Posts (moments, promotional with admin approval, likes, comments)         | MISSING | None                                                                                                                  | None                                                        | No                  | Nothing exists. Needs models, admin approval, and the rule that promotional posts never reach the agent.                                                                                                                                                                        | P2          |
| A11 | Travel companions (opt-in, match score, block, report)                    | MISSING | None                                                                                                                  | None                                                        | No                  | Nothing exists. Needs opt-in model, scoring service, block/report and UI.                                                                                                                                                                                                       | P2          |

Spot checks run for this audit (not just the older matrix): searches for
`want-to-go`, `check-in`, `companion`, `matchScore`, `problemReport` and
`promotional` across `apps/api/src` and `apps/web` returned no implementation
hits; `interests` occurs only in `apps/api/src/cli/agent-run.cli.ts`; the place
detail page has no map component.

No scope part is officially cut. There is no product-owner cut decision
anywhere in the repository, so a MISSING part counts as missing rather than cut.

## 3. Stage 3 observability status matrix

The four evidence columns are deliberately separate: local, integration,
deployed production, and missing.

| #   | Item                                       | Local                 | Integration                                | Production                             | Evidence                                                                                                                                                                                                                             |
| --- | ------------------------------------------ | --------------------- | ------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1  | Structured logs and redaction              | Verified              | Verified                                   | Not verified                           | `observability/event.ts`, `redaction.ts`, `redaction.spec.ts`                                                                                                                                                                        |
| B2  | `runId` / `requestId` correlation          | Verified              | Verified                                   | Not verified                           | `run-index.ts`, `run-trace.ts`, Phase 3.4 browser run showed matching ids in the database                                                                                                                                            |
| B3  | Tool, model, repair, validator events      | Verified              | Verified                                   | Not verified                           | Event catalogue in `event.ts` (`model.call.*`, `tool.call.*`, `repair.*`)                                                                                                                                                            |
| B4  | Token usage tracking                       | Verified              | Verified                                   | Not verified                           | `gemini-model-provider.ts` maps provider usage metadata to prompt/completion/total counts                                                                                                                                            |
| B5  | Actual model cost and pricing source       | **Missing by design** | N/A                                        | N/A                                    | `metrics.ts` reports that no reviewed price table and no spend cap exist; it returns a reason instead of a number. Nothing is estimated.                                                                                             |
| B6  | Request-open to Save lifecycle, both modes | Verified              | Verified                                   | Not verified                           | Phase 3.4: 131 s manual, 199 s agent, from server timestamps only; a Save replay produced no second `plan.saved`                                                                                                                     |
| B7  | Durable PostgreSQL telemetry storage       | Verified              | Verified                                   | Configuration documented, not verified | `telemetry-store.ts`, `prisma-stores.ts`, `config.ts` (fails closed in production); migration applied on a disposable database                                                                                                       |
| B8  | Metrics aggregation and dashboard          | Verified              | Verified                                   | Not verified                           | `metrics.ts`, `metrics-reader.ts`, `apps/web/app/observability/{page,run,alerts}`                                                                                                                                                    |
| B9  | SLO definition and evaluator               | Verified              | Verified                                   | Not verified                           | `slo.ts`, `evaluator.ts`, `slo.spec.ts`                                                                                                                                                                                              |
| B10 | Scheduled evaluator execution              | Verified via CLI      | Verified                                   | **Not verified**                       | `.github/workflows/observability-evaluate.yml` exists (cron every 15 min). No run of it against the deployment is recorded here.                                                                                                     |
| B11 | Alert delivery, history, timestamps        | Verified (rehearsal)  | Verified                                   | **Not verified**                       | `alerting.ts`, `AlertHistory`; entries are labelled `source: "rehearsal"` or `"production"`. No production entry exists.                                                                                                             |
| B12 | Operator access control                    | Verified              | Verified                                   | Not verified                           | `operator-access.ts`, `operator-access.spec.ts`; 401 vs 403 distinction; read-only routes                                                                                                                                            |
| B13 | Production environment configuration       | N/A                   | N/A                                        | **Not verified**                       | Render, Vercel and GitHub Environment settings are dashboard-side. `docs/observability-runbook.md` §2a documents them; nothing in the repository proves them.                                                                        |
| B14 | ODS-07 integration-test stability          | Fixed                 | 6/6 parallel runs passed, full suite 98/98 | N/A                                    | Root cause was shared alert ids from a hardcoded evaluation instant across parallel files sharing one database. Caveat: the failure is intermittent and did not reproduce on demand when the old value was restored (4 runs passed). |

### 3.1 The alert chain, kept separate

- **Rule exists**: yes, in `alerting.ts`, with unit tests.
- **Evaluator runs**: locally and in the workflow definition. No production run is evidenced.
- **Condition fires**: demonstrated in rehearsal and in integration tests. Not in production.
- **Notification delivered and recorded**: **no evidence anywhere**. The alert history row is the only record, and only a `source: "production"` row would be production proof.

## 4. Evidence and verification gaps

1. No production observability evidence of any kind is stored in the repository: no scheduled run output, no `source: "production"` alert row, no delivery record.
2. There is no browser automation infrastructure (no Playwright or similar) in the repository. Phase 3.4's browser runs were performed through an IDE browser, so they are real but not reproducible by a single command.
3. Deployment URLs and dashboard settings are not in the repository, so every "on the deployment" rubric step is NOT VERIFIED from here.
4. The ten-request Agent-vs-Manual experiment (criterion 4) has not been run. Only one request per mode was measured.
5. Model cost cannot be reported: there is no reviewed price table and no configured cap, so any number would be invented.
6. `docs/telemetry.md` section 9 still says "No dashboard, SLO or alert exists today", which is true only as of Phase 2.2 and is contradicted by section 10. It is a stale statement, not a deleted record.

## 5. Prioritized implementation backlog

Priority order follows: correctness and authorization, then missing P0/P1 features, then telemetry correctness, then production verification, then documentation.

### C1 - Two-account collaborative editing (P0, first)

- **Problem**: only the plan owner can edit, so the rubric's two-account scenario cannot be performed.
- **Required behaviour**: a group member with edit rights can open and edit another member's draft; a conflicting edit returns 412 with the current ETag and the UI reloads rather than overwriting.
- **Files**: `apps/api/src/plans/plans.controller.ts`, the repository layer, `apps/web/app/plan/actions.ts`.
- **Dependencies**: A4 groups/roles.
- **Acceptance criteria**: two accounts edit one schedule; neither loses a change silently; a stale `If-Match` is refused.
- **Tests**: an E2E spec with two authenticated users, one stale write, one successful write.
- **Evidence**: test names and counts, plus a browser walkthrough with two sessions.
- **Risk**: Medium (authorization change touches the Save path).

### C2 - User profile and interests (P0)

- **Problem**: interests exist only inside a CLI request; a user cannot set them.
- **Required behaviour**: a stored interests profile, read by the agent request, editable in the web app.
- **Files**: `apps/api/src/profile` module, `MemberProfile` Prisma model and `20261220150000_member_profile` migration, `apps/web/app/profile`, `apps/web/components/profile/interests-form.tsx`.
- **Dependencies**: none.
- **Acceptance criteria**: set interests in the UI, see them in the next agent request; names and emails never sent to the model.
- **Tests**: API E2E for read/write and ownership (`test/profile/profile.e2e-spec.ts`, MP-01..MP-07), validation (`profile.validation.spec.ts`, PV-01..PV-09), the agent tool (`get-profile.tool.spec.ts`, GP-23/GP-24), web test for the form (`lib/profile-form.test.mjs`, PF-01..PF-06).
- **Evidence**: migration applied on the dev database (`prisma migrate status`: up to date), browser walkthrough (select, save, confirmation, persisted after reload).
- **Risk**: Medium (schema change).
- **Status**: DONE. `GET`/`PATCH /me/profile`; identity from the verified JWT only; the vocabulary is the dataset's 17 interests with a cap of 8; the agent's `get_profile` reads the stored interests.

### C3 - Deployment verification sweep (P0, verification only)

- **Problem**: every "on the deployment" step is unverified, including groups/caps, both planning modes and operator access.
- **Required behaviour**: run each rubric walkthrough once on the deployment and record what was observed.
- **Files**: documentation only (`docs/observability-runbook.md` §13a, `PA5_SCOPE_MATRIX.md`).
- **Dependencies**: deployment access and credentials.
- **Acceptance criteria**: each rubric step marked with an observed result, never assumed.
- **Tests**: none (manual), but each observation quotes an id or a screen.
- **Evidence**: recorded ids and screenshots.
- **Risk**: Low technically, but requires access (a human dependency).

### C4 - Your places (P1)

- **Problem**: want-to-go, check-in, visit map and review-after-check-in do not exist.
- **Required behaviour**: the four behaviours, and the API refuses a review without check-in.
- **Files**: Prisma models, `apps/api/src/places` or a new `visits` module, web pages.
- **Dependencies**: C2 (a profile to attach them to).
- **Acceptance criteria**: add to want-to-go, check in, see the visit map, review allowed only after check-in.
- **Tests**: E2E for the refusal rule especially.
- **Evidence**: the refusal test failing before the rule and passing after.
- **Risk**: High (largest single gap: models, API, UI).
- **Progress (Stage 2.5)**: the want-to-go list was done and verified.
- **Progress (Stage 2.6/5)**: **all four behaviours are done and verified locally**. `CheckIn` and
  `PlaceReview` are additive tables with composite primary keys, cascade foreign keys and
  indexes. The server derives the member from the JWT, keeps a repeated check-in as one visit,
  and refuses a review without a stored check-in even when the body claims otherwise. The visit
  map is a dependency-free SVG using the dataset's real coordinates, with links to place detail
  and an explicit skipped list for unusable coordinates. Evidence: 19 service tests, 21 E2E cases
  with two accounts, 9 PostgreSQL integration tests, 20 web tests, and a browser walkthrough
  covering both accounts, persistence after reload and the mobile viewport. Deployment
  verification is still pending. See §9.2.

### C5 - Problem reports tied to a run log (P1)

- **Problem**: a stop cannot be reported.
- **Required behaviour**: report closed or wrongly priced, stored with the run id, listed.
- **Files**: a `ProblemReport` model, endpoint, `apps/web` UI.
- **Dependencies**: the existing run log.
- **Acceptance criteria**: a report appears in the list linked to its run.
- **Tests**: E2E create/read and authorization.
- **Evidence**: one real report from the browser.
- **Risk**: Medium.
- **Progress (Stage 2.6)**: implemented and verified locally. The report is stored with a real run id
  when one is in context and with `null` otherwise, the member sees only their own reports, and a
  repeated identical report is answered with `created: false` instead of a second row. The run-log
  link is rendered only for a report that has a run id, but the page behind it is operator-only.

### C6 - Holiday-aware planning (P1)

- **Problem**: holidays are carried but never act.
- **Required behaviour**: a public holiday changes the schedule (for example, closed places are excluded).
- **Files**: `apps/api/src/agent/domain/weather.ts`, plan rules, validator.
- **Acceptance criteria**: a holiday request produces a different schedule than the same request on a normal day, asserted by a test.
- **Tests**: one deterministic fixture test.
- **Evidence**: the two schedules side by side.
- **Risk**: Medium.

### C7 - Place detail map (P1)

- **Problem**: the detail page has no map.
- **Acceptance criteria**: a map component on the detail page, asserted by a web test.
- **Risk**: Low.

### C8 - Production evaluator and alert proof (P1, Stage 3)

- **Problem**: the evaluator has never been shown to run in production, and no production alert exists.
- **Required behaviour**: the scheduled workflow runs against the deployment, records `source: "production"`, and an alert opening and its resolution are observed.
- **Files**: workflow settings (dashboard), `docs/observability-runbook.md`.
- **Dependencies**: GitHub Environment secrets, Render settings (human).
- **Acceptance criteria**: a workflow run id, a `source: "production"` alert row with its timestamps, and a resolution row.
- **Tests**: none; this is operational evidence.
- **Evidence**: the run link and the alert rows, quoted.
- **Risk**: Medium (delivery depends on external configuration).

### C9 - Ten-request Agent vs Manual experiment (P1)

- **Problem**: criterion 4 is not measured.
- **Required behaviour**: ten identical requests in each mode, timed from `request.opened` to `plan.saved`.
- **Dependencies**: a stable deployment, a place dataset.
- **Acceptance criteria**: ten paired rows, each traceable to two event lines.
- **Risk**: Medium (time, quota).

### C10 - Model price table (P2)

- **Problem**: no cost can be reported.
- **Required behaviour**: a reviewed price table plus a cap, or an explicit statement that cost is out of scope.
- **Risk**: Low technically, needs a decision.

### C11 - Posts and travel companions (P2)

Both are missing entirely and are the lowest priority because nothing in the core planning flow depends on them.

## 6. Acceptance criteria for remaining P0/P1 tasks

Each item above already states its own. The shared bar for all of them:

- A task is DONE only when a test proves the behaviour _and_ the user-facing path was exercised (browser for UI, curl for API).
- A refusal rule (review without check-in, stale ETag, non-owner edit) must have a test that failed before the rule existed.
- No task is closed on the strength of a green suite alone.

## 7. Risks and dependencies

- Authorization changes (C1) touch the Save path that both planning modes depend on; run the full E2E suite after any change there.
- C3, C8 and C9 need deployment access, credentials and quota that this repository cannot provide. They are blocked on a human.
- The Gemini Free Tier quota (10 requests/min, 500/day) constrains C9; a ten-request run in each mode is feasible but slow.
- C4 introduces the largest schema change; it should not be started before C2 settles the profile model.

## 8. Recommended implementation sequence

1. C3 (verify what already exists on the deployment) - cheap, and it stops us from building things that already work.
2. C1 (collaborative editing) - a P0 rubric gap in existing code.
3. C2 (profile and interests) - unblocks C4.
4. C8 (production evaluator and alert proof) - Stage 3 closes on evidence, not code.
5. C9 (ten-request experiment) - needs C3 done first.
6. C4, C5, C6, C7 - remaining Stage 2 features.
7. C10, C11 - lower priority.

This document does not claim any of these tasks is done.

## 9. Execution progress

### 9.1 Concurrent draft edits (C1, partial) - 2026-12-20

A real defect was found and fixed on the edit path: the ETag check and the
write were separate statements, so two edits from the same revision could both
pass and the second silently overwrote the first. `PlanRepository`
`appendRevisionIfCurrent` now does the check and the write in one transaction
that locks the plan row; the loser receives `412 PLAN_REVISION_CONFLICT`.

| Evidence | Result |
| -------- | ------ |
| PostgreSQL integration test (`test/plans/concurrent-edit.integration-spec.ts`) | 1 test, passed, repeated 8/8 |
| In-memory unit test of the conditional append | Passed |
| Contract test D-16 (two concurrent PATCHes from one ETag) | 200 + 412, exactly one winner |
| API e2e | 21 files, 549 tests passed |
| API unit | 93 files, 1313 tests passed |
| Integration (disposable PostgreSQL, dataset imported) | 16 files, 99 tests passed |

Still open for C1: a second account cannot edit another member's draft,
because `docs/DECISIONS.md` M5-B makes the pre-Save draft owner-private. That is
an authorization decision for the team, not an implementation gap.

### 9.2 Your places: the want-to-go list (C4, partial) - 2026-12-21

The brief (scope part 3) and the rubric define "your places" as four behaviours:
a want-to-go list, visited places through check-in, a map of where you have
been, and 1-5 star reviews only after a check-in. These are four different
facts, not one list, so they are modelled separately. Only the first was built
here; the others are not claimed.

| Evidence | Result |
| -------- | ------ |
| API E2E (`test/saved-places/saved-places.e2e-spec.ts`) | 10 tests passed (YP-01..YP-10), two real accounts |
| API unit (`src/saved-places/saved-places.service.spec.ts`) | 8 tests passed (YS-01..YS-08) |
| PostgreSQL integration (`test/saved-places/saved-place-persistence.integration-spec.ts`) | 7 tests passed (SPI-01..SPI-07) |
| Migration on a fresh database | all 10 migrations applied from zero, schema identical to the upgraded one |
| Migration on the existing database | applied as an upgrade by `prisma migrate deploy` |
| Browser | saved `p001` from `/places/p001`, listed it on `/places/mine`, reloaded and saw "Đã lưu", removed it and saw the empty state |

Decisions recorded:

- The want-to-go entry is one row per (member, place), with that pair as the
  primary key, so a repeated save cannot create a duplicate and no code has to
  check first.
- The list is per member and is read from the verified token. No route accepts a
  member id, so another member's list is unreachable by construction.
- The agent's `get_profile` `visitedPlaceIds` source is **not** fed from this
  table: a want-to-go place is not a visit, and conflating them would tell the
  model a member has been somewhere they have not.

Limitations:

- Check-in, the map of visits and reviews are no longer limitations: they were
  completed later the same day in §9.4. This section still describes the
  want-to-go slice only.
- `/places/mine` is not in the main navigation yet; it is reached from the place
  detail page. `/places/visits` is reached the same way.

Not verified:

- The deployment walkthrough: this was verified locally, not on a public
  deployment.

### 9.3 Problem reports (C5 / S8 / F9) - 2026-12-21

The brief asks a member to report a stop as closed or wrongly priced and to see
it in the report list linked to that run's log. The rubric adds the place link
and the run correlation. The four categories are the brief's own:
`closed`, `wrong-price`, `too-far`, `not-a-good-fit`; no moderation workflow was
invented, because nothing in the sources asks for one.

| Evidence | Result |
| -------- | ------ |
| API E2E (`test/problem-reports/problem-reports.e2e-spec.ts`) | 14 tests passed (PR-01..PR-14), two real accounts |
| API unit (`src/problem-reports/problem-reports.service.spec.ts`) | 9 tests passed (PS-01..PS-09) |
| PostgreSQL integration (`test/problem-reports/problem-report-persistence.integration-spec.ts`) | 6 tests passed (PRI-01..PRI-06) |
| Web unit (`apps/web/lib/problem-report-form.test.mjs`) | 8 tests passed |
| Migration on a fresh database | all 11 migrations applied from zero to `atp_problem_fresh`, zero drift against `schema.prisma` |
| Migration on the existing database | `20261221020000_problem_report` applied as an upgrade, zero drift |
| Browser | reported `p001` as wrong-price with no run context; reported `p003` as too-far from a real agent run and the stored row kept that run id; both listed on `/problem-reports`, the run-log link only on the second; filtering by a category with no reports showed the empty state |

Decisions recorded:

- `runId` is optional and nullable. A report from the place detail page stores
  `null` and the UI says so; no id is invented to fill the field.
- The reporter comes from the verified token only (`callerId(request)`); no
  route accepts a member id, and an extra one in the body is refused.
- A repeated identical report is not an error and not a second row: the
  (reporter, place, category, run) tuple is unique and a duplicate is answered
  with `200` and `created: false`.
- The detail text is length-bounded and stored as plain text; no name, email or
  credential is written to the row.

Limitations:

- ~~The run-log link goes to `/observability/run?runId=...`, which is operator-only.~~
  **Closed 2026-12-21** (`fix(pa5): provide reporter-safe problem report logs`): the list
  now links to `/problem-reports/[reportId]/run-log`, backed by
  `GET /api/v1/problem-reports/:reportId/run-log`. The endpoint serves a redacted read
  model and answers only when the report is the caller's and the run is owned by the
  caller, using the new `PlanningRun` ownership table. `OperatorGuard` is unchanged.
  Evidence: PS-10..PS-15, PR-15..PR-20 (two accounts), PRI-R01..PRI-R04 on PostgreSQL,
  EP-10b; in a browser the owner read the safe view and a second account got the uniform
  "no log" state.
- Reports from a run context are made from the candidate review page; the stored
  run id is what keeps them traceable afterwards.

Not verified:

- The deployment walkthrough: verified locally, not on a public deployment.

### 9.4 Your places: check-in, visit map and reviews (C4 / S3 / F2) - 2026-12-21

This closes the three sub-capabilities left open in §9.2. The sources (brief scope
part 3 / F2, the PA5 rubric's S3 row, `PA5_SCOPE_MATRIX.md` and
`PA5_IMPLEMENTATION_PLAN.md`) require strictly four behaviours: want-to-go,
check-in, a map of visited places, and 1-5 star reviews allowed only after a
check-in. They do not define repeated check-ins, review privacy, review text or
a map provider, so those choices are recorded here as the smallest consistent
implementation rather than presented as source requirements.

| Sub-capability | Implementation | Local evidence |
| -------------- | -------------- | -------------- |
| Want-to-go | Unchanged `SavedPlace`, `/me/places`, `/places/mine` | 10 E2E, 8 unit, 7 integration cases from Stage 2.5; CK-11 re-checks that a saved-only place is never a visit |
| Check-in | `CheckIn` table, `PUT/DELETE /me/check-ins/:placeId`, `GET /me/check-ins`, detail-page button with timestamp | CS-01..CS-10, CK-01..CK-11, VPI-01..VPI-04, VPI-08 |
| Visit map | `GET /me/check-ins/map`, `/places/visits`, SVG projection from real `lat`/`lon`, clickable pins, skipped list | CS-08..CS-10, CK-09..CK-11, VM-01..VM-12, two-account browser walkthrough |
| Reviews | `PlaceReview` table, `PUT/DELETE /me/reviews/:placeId`, `GET /me/reviews`, `GET /places/:placeId/review-eligibility`; 1-5 integers, private, check-in-gated | CS-11..CS-19, RV-01..RV-10, VPI-05..VPI-09, reload in browser |

Decisions where the sources are silent:

- **Repeated check-in** is idempotent: the pair (member, place) is the primary key and
  the first timestamp is kept. A second check-in is not a second visit; this is what
  "have I been here?" and the map both need.
- **Reviews are private to the author** and one member has at most one review per
  place; writing again edits it. Nothing in the brief asks for public reviews, so no
  visibility setting or public read endpoint was invented, and no member name or
  email is stored with a review.
- **Only a star rating is required.** No mandatory review text was added.
- **The map has no tile provider in this repository** (`apps/web/package.json` has no
  map dependency and no map component existed). Rather than add a dependency without
  approval, the map is a dependency-free SVG projected from the dataset's real
  coordinates. It is not a decorative image. Places with missing or out-of-range
  coordinates are listed as skipped instead of pinned at a guessed position.
- **A check-in is self-declared.** No GPS or location tracking is read and no claim
  of physical verification is made.

Security properties: the member always comes from the verified token; no endpoint
takes a member id, and review writes send only a rating. Eligibility is read from
`CheckIn` on the server on every write, so a crafted `checkedIn` flag, user id or
direct API call cannot bypass it. Every repository query filters by the member,
and the review table has no eligibility column that could assert it by itself.
All nine new protected endpoints are registered in `test/support/protected-endpoints.ts`
so a missing guard fails the auth matrix.

Verification executed (all exit 0): full API suite 1366 unit + 762 E2E tests;
PostgreSQL integration suite 125 tests; web suite 75 tests; typecheck, lint and
format:check clean. Migration applied as an upgrade on the existing database and
from zero on a freshly created one, with `prisma migrate diff --exit-code` returning
0 (no drift) both times.

Not verified:

- The deployment walkthrough: local browser and local services only. Deployment
  verification is pending until the pushed commit is confirmed live.
