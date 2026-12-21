# PA#5 Scope Matrix

Phase 1 deliverable. Read-only audit of the repository at
`main` / `30b562773a1ba954a5ba045b5c88229b35208f63` (merge of PR #46, tag `pa4`).
No `pa5` tag exists yet. No product feature was implemented or changed to produce this file.

## How to read this

The project brief has **ten scope parts** (section 4). The milestones document organises the
product into **eleven features F1–F11**. These are two different counting systems and this
matrix keeps them apart: every row below is one of the ten brief scope parts, and the
`Feature` column only says which F-id(s) the milestone document attaches to it.

The PA#5 rubric (criterion 2, 25 points) marks exactly these ten parts on the running deployment,
with a cut part costing nothing *only* if the product owners posted a decision under
"AI Travel Planner — questions for the product owners" and PA5.md links it.

### Status vocabulary

| Status | Meaning |
|---|---|
| `WORKING — VERIFIED` | End-to-end path exists in code **and** tests that were executed green in this phase. |
| `PARTIAL` | Something real exists, but the rubric's own walkthrough step would fail. |
| `MISSING` | No implementation found. |
| `BROKEN` | Implemented but observed not to work. |
| `NOT VERIFIED` | Cannot be checked safely in this phase. |
| `CUT — OFFICIAL EVIDENCE FOUND` | An official product-owner decision is in the repository. |

No row is `CUT` in this phase: **no official cut decision was found anywhere in the
repository**. See "Official cut decisions" below.

## The matrix

| ID | Required scope | Brief requirement | PA#5 verification requirement | Official cut decision | Current implementation | Evidence | Status | Gap / next action |
|---|---|---|---|---|---|---|---|---|
| S1 | Places: description, photos, map, menu, prices (F1) | Detail page with description, photos, map, a menu with prices | Open a detail page on the deployment | None found | `apps/web/app/places/[placeId]/page.tsx` renders description, `PlaceImage`, opening hours and menu; `apps/api/src/places` serves place + menu items in one response | Source read: page.tsx L67, L113, L151, L161. API detail endpoint exists | `PARTIAL` | **No map on the place detail page** (searched the page for Map/map: no match). Add a map component on the detail page. |
| S2 | Accounts: sign-in and interests profile (F2) | Sign in, set a profile of interests | Sign in, then set interests on the deployment | None found | Sign-in/registration: `apps/api/src/auth/auth.controller.ts` (`POST register`, `POST login`), `apps/web/app/login`, `app/register`. Interests profile: `apps/api/src/profile` (`GET`/`PATCH /me/profile`), `apps/web/app/profile`, `apps/web/components/profile/interests-form.tsx` | Executed: `profile.e2e-spec.ts` 7/7 (MP-01..MP-07, two real accounts), `profile.validation.spec.ts` 9/9 (PV-01..PV-09), `get-profile.tool.spec.ts` GP-23/GP-24, web `profile-form.test.mjs` PF-01..PF-06. Browser: saved interests persisted across a reload in PostgreSQL | `WORKING — VERIFIED` | Persisted in `MemberProfile` (`userId`, `interests String[]`, `updatedAt`), no PII. Identity comes only from the verified JWT, never a body or route id (MP-05). Vocabulary is the dataset's 17 interests, cap 8. Agent `get_profile` reads the stored interests. |
| S3 | Your places: want-to-go, check-in, visit map, reviews only after check-in (F2) | All four, and a review without check-in is refused | Add want-to-go, check in, see visit map, review with/without check-in | None found | **All four implemented and locally verified.** Want-to-go: `SavedPlace`, `/me/places`, `/places/mine`. Check-in: `CheckIn` (`20261221070000_check_in_and_review`), `PUT/DELETE /me/check-ins/:placeId`, idempotent with the first timestamp kept. Visit map: `GET /me/check-ins/map`, `/places/visits` with a dependency-free SVG projected from real dataset coordinates, clickable pins, and a skipped list for unusable coordinates. Reviews: `PlaceReview`, `PUT/DELETE /me/reviews/:placeId`, integer 1–5, private to the author, gated by a stored check-in on the server | Executed: `check-ins.service.spec.ts` 19/19, `check-ins.e2e-spec.ts` 21/21 (two real accounts), `check-in-persistence.integration-spec.ts` 9/9 on PostgreSQL, web tests 75/75. Browser: two accounts isolated, saved-only place absent from the map, reload persisted, mobile checked | `WORKING — VERIFIED` | Deployment verification pending until the commit is pushed live. |
| S4 | Groups: invite by link, group total, per-member spending caps (F3) | Invite a second account by link, set group total and a cap per member | Do it on the deployment | None found | Invites: `apps/api/src/groups/invites.controller.ts`, `invites.service.ts`, `invite.ts`; join UI `apps/web/app/groups/join/page.tsx`. Caps + total: `caps.e2e-spec.ts` (16 tests) and the group page with `CapForm` | Executed: full API suite green including `caps.e2e-spec.ts`. CAP-01/01b/01c/06/08, CAP-09 (identity from token, not body), CAP-10 (non-member 403) | `WORKING — VERIFIED` | Deployment re-check still needed in Phase 3 (local tests only, not the live site). |
| S5 | Weather and public holidays (F4) | A rainy afternoon or a public holiday request is taken into account | Make such a request on the deployment | None found | Weather: `apps/api/src/agent/domain/weather.ts`, `get-weather.tool.ts`, V5 rain rule. Holidays: `holiday: string \| null` is part of the weather value | `weather.ts` L8, L19, L30, L79; `save-m6-rules.e2e-spec.ts` V5 cases executed green | `PARTIAL` | Holidays are carried as a weather field but there is no evidence of holiday-aware planning behaviour or a test for it. Needs a holiday-specific test and possibly agent policy. |
| S6 | Schedule and spending in both Agent and Manual modes (F7) | Build a schedule in manual mode with the same data and the same validator | Use the deployment in manual mode | None found | Agent mode: complete (run → draft → confirmations → Save). Manual mode: **implemented in Phase 3.0** — `/plan/manual` (`apps/web/app/plan/manual/`, `components/travel/manual-planner.tsx`, `lib/manual-mode.ts`) builds a schedule by hand and stores it through the same `POST /plans` → `PATCH` → Save path, so the same `DefaultPlanValidator` and `calculateBudget` judge it (`test/plans/manual-mode.e2e-spec.ts`, MM-E2E-01..08). Phase 3.4 drove both modes to a successful Save in a real browser (publication `2185a051…` manual, `f5962361…` agent), verified locally, not yet on the deployment | Keyword searches; web routes; the manual-mode code and its tests; Phase 3.4 browser run | `PARTIAL` | The flow exists, is tested and has now been exercised end-to-end in a browser locally, but not on the deployment, and there is no read-only validate endpoint, so pre-Save feedback is structural only; the validator's own answer arrives at Save. See `PA5_IMPLEMENTATION_PLAN.md` §6. |
| S7 | Collaborative editing without silently overwriting another member's change (F8) | Two accounts edit the same schedule at once; neither loses the other's change without warning | Two accounts edit one schedule | None found | Optimistic locking is real: mandatory `If-Match`, strong ETag, 412 naming the current ETag, frontend re-reads and reports conflicts rather than overwriting (`apps/web/app/plan/actions.ts` L363–L472) | `plans.controller.ts` L116–L176, L242; `draft-lifecycle.e2e-spec.ts` D-11, D-12, D-14; `save-m6-rules.e2e-spec.ts` M6-SAVE-STALE; frontend action comments 1–4 | `PARTIAL` | **Only the plan owner can edit the draft** (D-13: a non-owner cannot edit). So "two accounts edit the same schedule" is not achievable as the rubric describes, even though the anti-overwrite mechanism is sound. Needs a shared-edit or group-edit path plus a real two-account test. |
| S8 | Report a problem on a stop, connected to the run log (F9) | Report a stop as closed or wrongly priced; see it in the report list linked to that run's log | Do it on the deployment | None found | **Implemented in Stage 2.6** (`feat(pa5): implement problem reports`): `ProblemReport` model (`20261221020000_problem_report`), `apps/api/src/problem-reports` (`POST /problem-reports`, `GET /me/problem-reports`, `GET /problem-reports/:reportId`), web form on the place detail page and on the agent candidate page, and `/problem-reports` list. `runId` is nullable and is stored only when a real run is in context - no id is ever invented | Executed: `problem-reports.e2e-spec.ts` 14/14 (PR-01..PR-14, two real accounts), `problem-reports.service.spec.ts` 9/9 (PS-01..PS-09), `problem-report-persistence.integration-spec.ts` 6/6 on PostgreSQL (PRI-01..PRI-06), web `problem-report-form.test.mjs` 8/8. Browser: reported `p001` as wrong-price (no run), `p003` as too-far from a real agent run (run id kept), saw both on `/problem-reports` with the run log link only on the second | `PARTIAL` | All four brief categories, listing, place link and run correlation exist, and the reporter can now open the associated safe run log (`GET /problem-reports/:reportId/run-log`, web `/problem-reports/[reportId]/run-log`) - verified locally only. Still missing for `WORKING — VERIFIED`: a deployment walkthrough. See "S8 run log" below. |
| S9 | Posts: moment posts, business promotional posts with admin approval, likes, comments (F10) | All five behaviours | On the deployment | None found | None. `promotional` → 0 files; `business`/`admin` hits are unrelated code (e.g. Prisma internals) | Keyword searches; no Post/Like/Comment model | `MISSING` | Needs models, admin approval flow (P3), and UI. Note P3 requires promotional posts never reach the agent. |
| S10 | Travel companions: opt-in, AI match score, block and report (F10) | All four | On the deployment | None found | None. `companions` → 0 files; `matchScore` → 0 files | Keyword searches; no model | `MISSING` | Needs opt-in model, scoring service, block/report, UI. |

## Cross-cutting rubrics (not one of the ten parts, but scored)

| ID | Required | Current state | Status |
|---|---|---|---|
| X1 | Public deployment of `pa5` over HTTPS showing its commit (criterion 1, 10 pts) | Deploy configs exist (`docker-compose.prod.yml`, `deploy.env.example`). **No version endpoint and no commit-hash display** were found. No `pa5` tag | `PARTIAL` |
| X2 | Logs, metrics, traces, dashboard, SLO, alert that has fired (criterion 3, 20 pts) | Only a JSONL run log: `apps/api/src/agent/loop/run-log.ts` + `run-log.sink.ts` (runId, requestId, userId, groupId, model, status, limitReached, toolCalls, repairRounds, durationMs). **No trace with per-tool spans, no metrics, no dashboard, no SLO, no alert** | `PARTIAL` |
| X3 | Agent vs manual on 10 requests, timed from system events (criterion 4, 15 pts) | Phase 3.1 makes it measurable: `request.opened` is recorded when either mode's page opens (`POST /request-lifecycle/opened`), the request id is stored on the plan and kept across edits, and `plan.saved` is written only on a `201` Save. `measureRequestLifecycle` pairs them per mode. Since Phase 3.3 the request identity is persisted and enforced: `POST /plans` refuses an id the server did not mint and takes the mode from the recorded request, so a page opened as manual cannot be stored as agent. `docs/manual-vs-agent.md` defines the method, with no results yet: the ten requests have not been run | `PARTIAL` |
| X4 | One incident post-mortem with evidence-linked timeline (criterion 5, 20 pts) | `docs/postmortem/` does not exist | `MISSING` |
| X5 | PA5.md, ACCESS.md (never committed), walkthrough recording | `PA5.md` absent; `ACCESS.md` absent **and not in .gitignore** (rubric requires it be listed there) | `MISSING` |

## Totals

- `WORKING — VERIFIED`: **2** (S3 Your places, S4 Groups and caps)
- `PARTIAL`: **6** (S1, S2, S5, S6, S7, S8)
- `MISSING`: **2** (S9, S10)
- `BROKEN`: **0**
- `NOT VERIFIED`: **0**
- `CUT` with official evidence: **0**

S3 is **complete locally**: want-to-go, check-in, visit map and check-in-gated reviews are
all implemented and verified with two accounts. Earlier in Stage 2.5 only want-to-go
existed; the remaining three sub-capabilities are now covered by the `CheckIn` and
`PlaceReview` tables, the check-in-gated write path, the SVG visit map built from real
coordinates, and the browser walkthrough. Deployment verification is still pending.

S8 moved from `MISSING` to `PARTIAL` in Stage 2.6: problem reports are implemented and
verified locally for all four categories, the listing, the place link and the run
correlation. The operator-only run-log link was closed afterwards: the reporter now has a
dedicated safe log view, so the member can read the log of a run they own.

### S8 run log (reporter-safe access)

- **Root cause of the `403`:** the list linked a report with a `runId` to
  `/observability/run?runId=…`, and every `/observability/*` route is behind
  `OperatorGuard`, which refuses a normal member.
- **Fix:** a dedicated endpoint `GET /api/v1/problem-reports/:reportId/run-log` and the web
  route `/problem-reports/[reportId]/run-log`. `OperatorGuard` was not touched and the
  operator observability pages are unchanged.
- **Ownership:** `runId` used to be only an ephemeral correlation id, so there was no
  server-side owner to check. A durable `PlanningRun` table (`20261221030000_planning_run`,
  `id`/`ownerId`/`groupId`/`createdAt`) is now written whenever a run starts, and the
  endpoint answers only when the report belongs to the caller **and** the run is owned by
  the caller.
- **Uniform refusal:** a report that is missing, someone else's, has no run, or points at
  a run owned by someone else returns `404` in the same shape, so nothing is leaked about
  other members' runs. Unauthenticated requests get `401`.
- **Redaction:** the read model (`apps/api/src/problem-reports/reporter-run-log.ts`)
  exposes only timestamps, event names, statuses, durations, tool names, validator
  outcomes and the limit flag. Raw attributes, prompts, model output, tool arguments and
  results, user ids and telemetry error codes are dropped.
- **Evidence (local):** `problem-reports.service.spec.ts` PS-10..PS-15,
  `problem-reports.e2e-spec.ts` PR-15..PR-20 (two real accounts),
  `planning-run-ownership.integration-spec.ts` PRI-R01..PRI-R04 on PostgreSQL,
  `planning-runs.e2e-spec.ts` EP-10b. Browser: the owner opened the safe view (3 lifecycle
  events, 5000 ms, no operator rights) and a second account saw "Không có log để xem" on
  the same URL.
- **Not done:** the deployment walkthrough.

Per the rubric's criterion 2 bands, two missing parts (S9, S10) and seven partial ones
with no cut decision sit in the "one or two parts missing or broken → 15–22" band when only
the missing parts are counted, and lower if the partials are counted as broken too.
**No score is estimated here** — the matrix records state, not marks.

## Official cut decisions

Searched the whole repository (`.md` files, excluding `node_modules`) for
"questions for the product owners" and "product owner".

Found: only references to the product owners' **data** repository
(`DuyITLOR/ai-travel-planner`, `data/` at commit `50d277c`) in `PA3.md` line 32 and
`docs/DECISIONS.md` line 30.

**No scope-cut decision and no URL to such a decision exist in the repository.**
Therefore every one of the ten parts remains in scope, and any part we do not build counts as
missing. The team must obtain the decisions externally from
"AI Travel Planner — questions for the product owners" before PA5.md can list a cut.

## Unresolved scope decisions

1. Is any part officially cut? No decision is available locally; S1–S10 are all in scope until one is produced.
2. Whether "editing together" is satisfied by owner-only editing with a conflict warning, or requires two distinct accounts to edit one schedule. The rubric says "two accounts edit the same schedule at once", which the current owner-only rule does not meet.
3. Whether public holidays need planning behaviour beyond being carried in the weather value.
4. Whether the place detail map is required on the detail page or the search page suffices (the F1 text says the detail page has a map).
