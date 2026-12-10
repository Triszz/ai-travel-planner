# AI-LOG.md — PA#2 (CSC13114)

Team: 23127376 — Hồ Gia Huy · 23127503 — Trần Thanh Trí

## 2026-11-16 — Stack and repository layout

- **Tool:** Claude (claude.ai chat)
- **Asked for:** A PA#2 plan checked against the rubric, then the repository layout and first files.
- **Kept:** Creating `.gitignore` and `.env.example` before the first commit; names-only env templates; keeping the Python agent and Redis out of the PA#2 checks.
- **Changed:** The first plan assumed Node, Fastify and Vitest. Our team uses Next.js, NestJS and PostgreSQL with Prisma, so we asked again and got an npm-workspaces monorepo (`apps/api`, `apps/web`). We noticed because the commands and tools in the plan did not match our stack.
- **Rejected:** Putting Python and Redis checks into CI before any code uses them.

## 2026-11-16 — Rules file for a mixed Claude Code and Cursor team

- **Tool:** Claude (claude.ai chat)
- **Asked for:** A rules file and three-tier permissions (allowed, ask first, never) for a team that uses both Claude Code and Cursor.
- **Kept:** One main file, `AGENTS.md`, with Stack, Commands, Conventions, Never, Permissions and Enforcement; `CLAUDE.md` containing only `@AGENTS.md`; `.claude/settings.json` to enforce the "never" commands for Claude Code.
- **Changed:** I planned to name the file `AGENT.md`. The assistant pointed out that tools read `AGENTS.md` (with an S), so we used that name. `.claude/settings.json` was extended with `ask` entries for `AGENTS.md`, `CLAUDE.md`, Prisma schema and migrations.
- **Rejected:** Separate rule files for each tool (`.cursor/rules`, `.github/copilot-instructions.md`), because copies of the rules drift apart.
- **Limit we accepted:** Cursor does not enforce permissions. For it, the rules are advice and branch protection with required CI is the real gate.

## 2026-11-16 — Where the `.env` files live

- **Tool:** Claude (claude.ai chat)
- **Asked for:** The environment templates and the README setup steps.
- **Changed:** The assistant first said to keep a single `.env` at the repository root. I questioned it, because the web app and the backend each need their own file. The assistant agreed: Next.js reads only `apps/web`, and NestJS and Prisma run from `apps/api`. We committed three templates (`.env.example`, `apps/api/.env.example`, `apps/web/.env.example`), and the web template holds only `NEXT_PUBLIC_*` values, so no secret can reach the browser. In the README the web file is copied to `apps/web/.env` instead of the suggested `.env.local`.
- **Rejected:** A single root `.env` shared by all apps.
- **Check:** `git ls-files` shows only `.env.example` files tracked; the real `.env` is ignored.

## 2026-11-16 — First push and documents

- **Tool:** Claude (claude.ai chat)
- **Asked for:** Branch and commit names for the first push, and the README, DECISIONS and AI-LOG skeletons.
- **Kept:** Pushing the setup through a pull request (PR #1).
- **Changed:** The assistant suggested four small commits. I committed everything as one (`f2d58bb`). `docs/DECISIONS.md` was cut from six rows to two (stack, AI tools), because the other decisions (monorepo, contract endpoint, in-memory tests, who submits the zip) had not been made or done yet at that point; we only record a decision once it exists. Team member IDs replaced the README placeholders.
- **Rejected:** Leaving `<team name>` and `<student IDs>` placeholders in the README.
- **Rule added:** none from this commit.

## 2026-11-16 — PA#2 rubric review and initial architecture

- **Tool:** ChatGPT
- **Asked for:** Monorepo architecture proposal.
- **Kept:** Separate Next.js, NestJS and Python applications.
- **Changed:** Chose internal REST communication instead of introducing a queue immediately.
- **Rejected:** Direct PostgreSQL access from Python Agent.
- **By hand:** Reviewed service boundaries and approved the architecture.

## 2026-11-17 — Monorepo and development environment setup

- **Tool:** ChatGPT
- **Asked for:** Guidance on configuring npm workspaces, development scripts, Docker services, and environment variable examples.
- **Kept:** npm workspaces for the Node.js applications and Docker Compose for PostgreSQL and Redis.
- **Changed:** Consolidated the Node.js workspace setup at the repository root and adjusted the Prisma configuration to match the installed Prisma version.
- **Rejected:** Keeping conflicting Prisma configuration files for different major versions.
- **By hand:** Applied the configuration changes, ran npm workspace checks, and verified the local environment setup.

## 2026-11-17 — Quality checks and project documentation

- **Tool:** ChatGPT
- **Asked for:** Review and guidance on root-level lint, format, type-check, test commands, README instructions, and AGENTS.md rules.
- **Kept:** Separate commands for lint, format checking, type checking, and tests, exposed through the root package scripts.
- **Changed:** Updated the README development instructions to distinguish dependency installation, infrastructure startup, and frontend/backend development servers.
- **Rejected:** Claiming that CI already runs the documented checks before a GitHub Actions workflow has been configured.
- **By hand:** Ran the available checks and reviewed their results. Formatting, type checking, and tests passed; API lint remained blocked by the local Windows application-control policy.

## 2026-11-18 — Fix rules, env templates, untrack skill files

- **Tool:** Antigravity (Claude Sonnet / Gemini)
- **Asked for:** Fix accumulated issues from zip review: slim `AGENTS.md` Conventions, remove Observe telemetry completely, untrack 236 Prisma skill files from AI tool directories, add `.gitattributes` for LF normalisation, clarify README setup order, and unify model key ownership.
- **Kept:** `skills-lock.json` confirmed skill files are restorable before untracking. `.claude/settings.json` extended with 6 new `ask` entries and `Edit(./apps/*/.env)` deny rule.
- **Changed:** Initial attempt removed `ObserveModule` from `app.module.ts` but left `ObserveInstrument` in `main.ts`, which would break typecheck. Caught during code review; completely removed `@nestjs/observe` from `apps/api/package.json`, `main.ts`, and `.env.example`. Removed `MODEL_*` from API `.env.example` to make `apps/ai-agent` the sole owner of model credentials. Added `prisma:generate` script to `apps/api/package.json` to back the README instruction.
- **Rejected:** Keeping hardcoded fallback secrets (`?? 'YOUR_APP_KEY'`) or leaving Observe half-removed. Rewriting history to remove tracked skill files was rejected in favor of `git rm --cached`.
- **Rule added:** "When `AGENTS.md` files are nested, the root file wins" added to Conventions (b0db066). Linked `(AI-LOG 2026-11-17, 2f73325)` to "Never claim that a check passed unless it was executed".

## 2026-11-19 — Remove Observe leftovers and align scaffold docs

- **Tool:** Antigravity (Gemini)
- **Asked for:** Clean up Observe leftovers discovered during peer review: drop `@nestjs/observe` from root `package-lock.json`, remove stale Observe documentation from `apps/api/AGENTS.md` and `apps/api/README.md`, and clarify Redis status in root `AGENTS.md`.
- **Kept:** Removing only the Observe dependency and its 62-line `apps/api/node_modules/@nestjs/observe` block from root `package-lock.json`, keeping all other lock entries intact.
- **Changed:** `apps/api/AGENTS.md` (removed "Production data: NestJS Observe" section) and `apps/api/README.md` (removed Observability section and link command) to prevent coding assistants from trying to configure or rely on Observe. Clarified in root `AGENTS.md` that Redis is not yet used in PA#2.
- **Rejected:** Leaving stale Observe documentation in workspace scaffold files; deleting workspace lockfiles prematurely before `npm ci` is verified on CI.
- **Note:** These leftovers were caught by manual peer review of the merged PRs rather than automated checks, highlighting the value of code review over automated linters alone.

## 2026-11-19: Fresh-clone verification of the four quality commands

- **Tool:** Claude (claude.ai chat).
- **Asked for:** A review of the lint, format, type check and test setup, then help diagnosing failures from a fresh clone.
- **Changed:** The assistant could only read the repository, not run the commands. Running them on a fresh clone found problems its review had not confirmed: a trailing blank line left in `apps/api/src/main.ts` (8bea446) and `apps/api/AGENTS.md` (3c1c3c7) by the Observe cleanup; `LayoutProps` missing because Next.js generates it into the git-ignored `.next/`; and `next-env.d.ts` (generated, git-ignored) being checked by Prettier, so `format:check` depended on command order. We also changed the assistant's plan: Docker was too slow, so we ran the commands directly on Windows in a new clone, and Prettier was not installed in the main working copy, so we ran the one from the fresh clone. Each fix is a separate commit (hashes in the evidence file).
- **Rejected:** Replacing `LayoutProps` with a hand-written type in `layout.tsx`. We generate the types with `next typegen` instead, so app code is not changed just to satisfy a check.
- **Not done, on purpose:** `npm audit fix --force`. `npm audit` reports 12 vulnerabilities, and the fix would rewrite `package-lock.json`, so it is left for a separate PR.
- **Result:** All four commands exit 0 on commit `31eea01`. Details in `docs/evidence/fresh-clone-verification.md`.

## 2026-11-19: GitHub Actions CI and branch protection

- **Tool:** Claude (claude.ai chat).
- **Asked for:** The CI workflow, the branch protection settings, the red-CI demonstration, and help diagnosing CI failures.
- **Changed:** The first CI run failed at the Lint step on the Linux runner (`Cannot find native binding` from oxlint), although the same four commands passed on Windows. The assistant suspected a lockfile created on Windows without Linux bindings, then doubted this because a `grep` for `linux-x64` returned matches. Listing the lockfile entries for oxlint showed only `win32` packages; the `grep` had matched declared optional dependencies, not installed ones. We regenerated `package-lock.json` (<hash>) and checked that `@oxlint/binding-linux-x64-gnu` was now present. After that, `format:check` failed on six `apps/web` files. The cause was CRLF line endings in our local working copy (`git ls-files --eol` showed `i/lf w/crlf`), not the repository content, so CI was not affected; we fixed it locally with `prettier --write`.
- **Not done, on purpose:** Switching the runner to `windows-latest` (it would hide the problem); using `npm install` instead of `npm ci` in CI; adding `apps/web` to `.prettierignore` to silence the check.
- **Result:** CI is green, `main` requires the `check` status check, and the red-to-green demonstration is in <PR link>. Details in `docs/evidence/ci-and-branch-protection.md`.

## 2026-11-20 — Contract test planning for POST /plans/{planId}/save

**Tool:** ChatGPT.
**Asked for:** A senior-engineer review of the project brief, the selected Save endpoint contract, and a test strategy aligned with the PA#2 rubric.
**Kept:** Treating the approved endpoint contract as the source of truth; organizing coverage around authentication and ownership, request validation, plan validation, budget rules, idempotency, publication lifecycle, RFC 9457 errors, security, and CI. The proposed test layers are unit tests, NestJS E2E tests with in-memory repositories, PostgreSQL integration tests, and fault-injection tests.
**Changed:** The initial test approach was expanded beyond checking HTTP status codes. The plan now includes response content types and Problem Details fields, persistence side effects, absence of side effects after failures, authorization at commit time, replay behavior, and concurrent publication scenarios.
**Rejected:** Starting implementation before the contract and test matrix were sufficiently clear. Also rejected treating the existing Hello World tests as evidence that the Save endpoint was already covered; the repository still had only the application scaffold and basic tests at this stage.
**By hand:** Inspected the repository structure, package scripts, existing NestJS tests, and the available Prisma files. Reviewed the endpoint scope and prepared the test-planning documents.

## 2026-11-21 — Review and revision of the Plan Save contract test matrix

**Tool:** ChatGPT.
**Asked for:** A critical review of the Plan Save test matrix against the approved contract, especially authorization, ETag preconditions, idempotency, budget enforcement, transaction behavior, and the PA#2 test-quality requirements.
**Kept:** The revised matrix structure and its scenario-based coverage. The latest version separates unit, NestJS E2E, PostgreSQL integration, and fault-injection responsibilities. It also includes deliberate contract-break checks and requires deterministic tests without real LLM calls or external network dependencies.
**Changed:** Refined several scenarios to remove ambiguity and overlapping assertions:

- Distinguished a retry while the first request is still processing from a retry after the first request has completed.
- Clarified that concurrent requests using different valid idempotency keys for the same revision must not create duplicate publications or publish events.
- Made backend-computed costs authoritative; model-generated cost values are treated as untrusted input.
- Clarified transaction-failure expectations: no partial durable publication or idempotency result, and no publish event before a successful commit.
- Removed duplicate or overlapping test cases and aligned the expected outcomes with the contract's status codes and Problem Details types.
- Added explicit checks for authorization before returning an idempotency replay, replay after the source plan advances, and saving an already-published older revision.
  **Rejected:** Using a generic inaccessible-resource response where the contract defines a specific error; assuming that a database rollback can undo an event already emitted to an external system; and treating an in-memory repository as sufficient evidence for PostgreSQL transaction and concurrency guarantees.
  **By hand:** Revised `docs/contract/POST-plans-planId-save-contract.md` and prepared the updated `docs/contract/plan-save-test-matrix.md`. Reviewed the changes with `git status` and kept the work on the `feat/contract-tests` branch.

## 2026-11-21 — Test architecture and implementation boundaries

**Tool:** ChatGPT.
**Asked for:** A repository-specific test architecture and an implementation roadmap for the Save endpoint, based on the actual NestJS, Vitest, Supertest, Prisma, and PostgreSQL setup.
**Kept:** Testing pure business rules in isolation; testing the HTTP contract through a real NestJS application; and reserving real PostgreSQL integration tests for transaction atomicity, uniqueness constraints, and concurrency. The proposed application boundary uses repositories and transaction-related ports so business logic can be tested without mocking the entire service.
**Changed:** Separated what each test layer can prove. In-memory E2E tests are intended to verify HTTP and application behavior, while PostgreSQL tests must verify database-specific guarantees. Fault-injection tests are reserved for uncertain commit outcomes and failures during publication persistence.
**Rejected:** Using SQLite or an in-memory database as a substitute for PostgreSQL concurrency tests; mocking the whole application service in E2E tests; and claiming that a test passes or that CI enforces a behavior before actually running the relevant check.
**By hand:** Reviewed the proposed architecture and implementation sequence. The next step is to inspect the remaining bootstrap and Prisma configuration details, then implement the tests against the agreed contract. No Save endpoint implementation or complete contract test suite has been claimed as finished in this entry.

## 2026-11-22 — Schedule, validator and budget specification for SavePlanService

**Tool:** ChatGPT.
**Asked for:** Propose the missing Schedule structure, backend validator rules and budget calculation so the team can proceed with `SavePlanService`, then review the implementation boundaries against the project brief and PA#2 scope.
**Kept:** A structured JSON Schedule with days, stops, selected items and explicit member cost allocation; five backend validation categories covering place/item existence, opening hours, travel time, spending limits and outdoor rain; deterministic VND cost allocation; and a `SavePlanService` that coordinates repositories, validation and publication rather than embedding domain rules in the controller.
**Changed:** The implementation was previously blocked because the team had no agreed Schedule schema, validator rules or budget formula. We now have concrete proposals to review, including how shared item costs are allocated and how the lowest active member spending cap is applied. These are proposals, not yet confirmed team decisions.
**Rejected:** A validator that always passes, trusting prices or place properties supplied by the Schedule, allowing the model to calculate money, and claiming that in-memory tests prove PostgreSQL transaction or concurrency guarantees.
**By hand:** The team must review and approve the proposed Schedule schema, cost-allocation policy, lowest-cap interpretation and validation rules before treating them as the project specification. Repository changes and implementation tests have not yet been claimed as completed.

## 2026-11-22 — In-memory group budget domain and data providers

**Tool:** ChatGPT.
**Asked for:** Review and guide the implementation of the in-memory group and group-member budget model, repositories, and budget data provider for the PA#2 Save endpoint.
**Kept:** Separate `Group` and `GroupMember` domain models; composite `(groupId, userId)` identity for group membership; active-member filtering; and a provider boundary that loads budget inputs without putting repository orchestration into the budget calculator.
**Changed:** The initial minimal group model was extended with `budgetVnd`, while group members gained `status` and `spendingCapVnd`. The in-memory store and providers were aligned with these models. Price lookup uses `(placeId, itemId)` rather than trusting prices embedded in the schedule.
**Rejected:** Treating inactive members as budget participants; adding unnecessary ownership or identity fields to the minimal group model without a confirmed requirement; and allowing model-generated prices to determine the published budget.
**By hand:** Implemented and reviewed the domain interfaces, in-memory storage and repository/provider wiring. The team remains responsible for explaining the budget rules and their assumptions.

## 2026-11-23 — Default plan validator and budget validation integration

**Tool:** ChatGPT.
**Asked for:** Review the `PlanValidator` boundary and guide the integration of schedule validation and backend budget calculation into the default validator.
**Kept:** `PlanValidator` as an application-facing abstraction; `DefaultPlanValidator` as the implementation that parses the schedule and obtains budget inputs through `BudgetDataProvider`; and the separation between schedule validity and budget validation results.
**Changed:** Registered `DefaultPlanValidator` in `PlansModule` through a factory that injects `BUDGET_DATA_PROVIDER`. The validator returns a schedule status separately from the budget result, so the Save service must inspect the actual validation and budget outcomes rather than assuming that a valid schedule means the budget also passed.
**Rejected:** A validator that always passes; embedding budget repository access in the controller; and assuming a property such as `budget.passed` without checking the actual `BudgetResult` interface.
**By hand:** Implemented the validator and provider wiring, then ran the available type-check, lint and test commands. The reported results were clean; these results were reported by the developer and were not independently executed by ChatGPT.

## 2026-11-23 — Contract-first implementation sequence for Plan Save

**Tool:** ChatGPT.
**Asked for:** Clarify whether executable contract tests should be written before implementing the Save endpoint, and review the next implementation step against the existing test matrix.
**Kept:** The approved endpoint contract and `docs/contract/plan-save-test-matrix.md` as the sources of truth for test expectations. Tests should be derived from the contract, not adjusted to match implementation behavior.
**Changed:** Corrected the proposed sequence: the test matrix had already been prepared, so the next step is to turn its applicable scenarios into executable tests, run them against the current application to establish the expected failures, and only then implement the service and controller. Test responsibilities remain separated between unit tests, NestJS E2E tests with in-memory repositories, PostgreSQL integration tests and fault-injection tests.
**Rejected:** Treating the Markdown test matrix as proof that executable contract tests already exist; implementing the endpoint first and writing tests afterward; and claiming that in-memory tests prove PostgreSQL transaction atomicity or concurrency guarantees.
**By hand:** Prepared the revised test matrix before this discussion and reviewed the proposed test-first sequence. The existence and current status of executable Save endpoint tests still need to be verified in the repository.

## 2026-11-23 — Phase 2.1: Save endpoint authorization

**Tool:** ChatGPT.
**Asked for:** Review and guide the implementation of the authorization checks for `POST /plans/{planId}/save` against the approved endpoint contract.
**Kept:** Owner-only access, the requirement that the owner must be an active member of the associated group, and the contract's indistinguishable `404 plan-not-found` response for missing plans, non-owners and inactive or missing memberships.
**Changed:** Extended the controller to check plan ownership and active group membership before proceeding to later state checks. Moved the associated-group existence lookup after membership verification to avoid revealing group state to unauthorized callers. Added authorization test coverage, including the inactive-membership case (`AUTHZ-011`).
**Rejected:** Returning different errors for a non-owner and an inactive member, and checking whether the associated group exists before verifying the caller's active membership.
**By hand:** Implemented the controller and test changes, then ran the relevant API checks. The reported unit and E2E test results passed; these results were reported by the developer and were not independently executed by ChatGPT.

## 2026-11-23 — Phase 3: Plan and budget validation integration

**Tool:** ChatGPT.
**Asked for:** Review and guide the integration of revision resolution, schedule validation and backend budget enforcement into the Save endpoint, following the approved contract.
**Kept:** Resolving the exact plan revision from the `If-Match` ETag; rejecting stale revisions with `412 plan-revision-conflict`; validating the resolved revision through `DefaultPlanValidator`; and returning `422` Problem Details for validation and budget failures.
**Changed:** Integrated the revision repository and validator into `PlansController`. Separated `plan-validation-failed` from `budget-exceeded`, including distinct violation codes for member spending-cap and group-budget failures. Added safe aggregate budget information to budget error responses while excluding per-member spending details. Kept the group-existence lookup after active-membership authorization.
**Rejected:** Treating a successful schedule validation as proof that the budget passed; trusting client- or model-provided cost values; exposing `memberSpending` in error responses; and treating the controller's default `201` response as proof that a publication had been created.
**By hand:** Implemented the controller integration, updated validation violation codes and group-budget messages, and added E2E coverage for successful validation, schedule-validation failure, member spending-cap failure and group-budget failure. The developer reported that API type checking passed, 82 unit tests and 33 E2E tests passed, lint and format checks passed, and `git diff --check` reported no issues. Publication persistence and idempotency remain for Phase 4.

## 2026-11-24 — Phase 4: Publication and idempotency implementation

**Tool:** ChatGPT.
**Asked for:** Review and guide the implementation of publication creation, immutable snapshots, idempotency handling and request ordering for `POST /plans/{planId}/save` against the approved endpoint contract.
**Kept:** The contract-defined idempotency scope and fingerprint; the 24-hour retention period; replay of completed responses; rejection of key reuse with a different fingerprint; lookup of an existing publication before stale-ETag rejection; and re-checking ownership and active group membership before committing a publication.
**Changed:** Extended the in-memory publication model and repository to retain the group association and original response representation. Added in-memory idempotency records for in-progress and completed requests, stored deterministic business-error responses, and added a reservation/re-check flow to reject overlapping requests using the same key.
**Rejected:** Treating an in-memory reservation as a distributed lock or claiming that the current implementation guarantees atomicity across multiple API instances. Also rejected checking the current ETag before looking up an already-published revision, because that would incorrectly reject a repeat save after the plan advances.
**By hand:** Implemented the controller, repository, store and fixture changes; reviewed the request-ordering logic; and ran the publication repository tests and Save endpoint E2E tests. The developer reported that the repository suite passed 7/7 and the Save endpoint E2E suite passed 21/21. These results were reported by the developer and were not independently executed by ChatGPT.

## 2026-11-24 — Phase 4: Publication and idempotency test coverage

**Tool:** ChatGPT.
**Asked for:** Review and guide additional E2E tests for idempotency replay, deterministic business errors, authorization changes during validation, revision changes, immutable snapshots and concurrent requests.
**Kept:** Tests that verify observable HTTP behavior and stored side effects, rather than relying only on mocked repository calls. Added an overlapping-request scenario to verify that a second request using the same in-progress key is rejected while the first request is still validating.
**Changed:** Expanded `save-publication.e2e-spec.ts` with cases for successful replay, key reuse, in-progress requests, existing publications, expired records, deterministic error replay, authorization re-checks, revision conflicts and lifecycle changes. Added a concurrency test (`IDEM-009`) that gates the first request inside validation and sends a second HTTP request before releasing it.
**Rejected:** Treating a seeded `in-progress` record test alone as proof of concurrent request handling; it does not exercise two overlapping HTTP requests. Also rejected interpreting the single-process concurrency test as proof of multi-instance concurrency safety.
**By hand:** Implemented and ran the E2E tests. The developer reported that the isolated `IDEM-009` test passed, followed by the complete Save endpoint E2E suite (21/21) and publication repository suite (7/7). These results were reported by the developer and were not independently executed by ChatGPT.

## 2026-11-25 — Phase 5: Contract test completion and CI verification

**Tool:** ChatGPT.
**Asked for:** Review the Save endpoint contract-test implementation and help verify that the tests cover the agreed authorization, validation, publication and idempotency behavior required by the PA#2 rubric.
**Kept:** Keeping the endpoint contract as the source of truth; preserving tests as independent checks of implementation behavior; and using the required CI status check as the merge gate. The team completed the contract-test work through PR #15 (`update/contract-tests`), which was merged into `main`.
**Changed:** The work moved from test planning and individual implementation phases to a consolidated contract-test suite. We reviewed the test commands and their expected results before treating the suite as evidence. The assistant emphasized that a successful test run alone does not prove that branch protection requires the CI check; these are separate requirements.
**Rejected:** Treating a green local test run as proof that GitHub branch protection is enforced; claiming PostgreSQL transaction or distributed-concurrency guarantees from in-memory tests; and changing contract expectations merely to make implementation tests pass.
**By hand:** Completed and reviewed the contract-test changes, ran the project quality checks, and merged PR #15. The developer reported that the required checks passed. PR #15 was merged into `main` on 2026-11-25.

## 2026-11-25 — Phase 5: Deliberate ownership contract break

**Tool:** ChatGPT.
**Asked for:** Design and review a deliberate implementation failure that violates the `POST /plans/{planId}/save` ownership contract without modifying the contract or its tests, so the required CI workflow could demonstrate a real failing check.
**Kept:** Removing only the initial plan-owner authorization guard from `PlansController`, while retaining the commit-time ownership check. This created an observable authorization failure before the commit stage and preserved the original contract tests as independent evidence.
**Changed:** The deliberate break was isolated in commit `4602f5e` (`test(api): demonstrate missing plan ownership guard`) on branch `test/deliberate-ownership-break`. The authorization E2E tests exposed the regression: non-owner and inaccessible-plan requests returned `422` or `409` instead of the contract-required indistinguishable `404 plan-not-found`. The required GitHub Actions check failed on PR #16.
**Rejected:** Modifying the contract, weakening the expected test assertions, deleting authorization tests, or introducing an artificial CI failure unrelated to the endpoint behavior. Also rejected merging the deliberately broken implementation.
**By hand:** Removed the initial ownership guard, ran the targeted authorization E2E suite, inspected the resulting failures, committed the deliberate break, pushed the branch, and opened PR #16. The developer captured the failing CI result. The red CI run was recorded at [PR #16 failing CI run](https://github.com/Triszz/ai-travel-planner/actions/runs/45583217958/job/139098176736?pr=16).

## 2026-11-25 — Phase 5: Restore ownership guard and verify the repair

**Tool:** ChatGPT.
**Asked for:** Review the minimal repair for the deliberate ownership regression, verify that the contract and tests remained unchanged, and check the resulting CI status before merging PR #16.
**Kept:** Restoring the original initial ownership guard immediately after the plan-existence check and before group-association and subsequent state checks. The guard returns the same `404 plan-not-found` Problem Details response for a plan owned by another user.
**Changed:** Restored the 12-line ownership guard in `PlansController` in commit `2e8c3aa` (`fix(api): restore plan ownership guard`). The repair kept the deliberate-break commit in the same PR, allowing the red-to-green history to remain visible. The required CI check subsequently completed successfully for the repaired head commit.
**Rejected:** Changing the authorization tests or endpoint contract to accommodate the broken implementation; broad refactoring during a narrowly scoped repair; and claiming that the in-memory implementation proves database-level atomicity or multi-instance concurrency guarantees.
**By hand:** Restored the guard, ran the targeted authorization E2E tests and the project quality checks, reviewed the staged diff, committed the repair, and pushed it to PR #16. The developer reported 11/11 targeted authorization E2E tests passing, 85/85 unit tests passing, 56/56 E2E tests passing, and successful lint, format, type-check and API build commands. The required GitHub Actions check was independently verified as successful for commit `2e8c3aa`. The developer subsequently merged PR #16 into `main`.
**Evidence:** [PR #16](https://github.com/Triszz/ai-travel-planner/pull/16) · [Failing CI run](https://github.com/Triszz/ai-travel-planner/actions/runs/45583217958/job/139098176736?pr=16) · [Successful CI run](https://github.com/Triszz/ai-travel-planner/actions/runs/45585706320/job/139106634824)

## 2026-12-05 — Milestone 1: Data layer and place search

**Tool:** Cursor (Cursor Agent, Claude Opus 4.5).

**Asked for:** Implement Milestone 1 of the AWAD AI Travel Planner: the place data layer, place search, place details, and a minimal frontend. Tests were requested before implementation. Later PA#3 milestones were explicitly out of scope.

**Kept:** Opening-hours evaluation as a pure, database-free domain function. The opening instant is inclusive and the closing instant is exclusive; overnight periods are checked against the previous weekday. The function evaluates local Vietnam time (`Asia/Ho_Chi_Minh`) using minutes-of-day integers, avoiding date-library behavior and implicit UTC conversion. The SQL pre-filter remains a broad superset, while the domain function is the single authority for open/closed status. Candidate eligibility is reusable domain logic applied by the service, so ineligible places are excluded from search results. The importer is transactional and idempotent on source IDs, and reports inserted, updated, and unchanged counts. Money is stored and returned as integer VND. The frontend consumes the API and does not read the dataset directly.

**Changed:** Added the `Place` and `MenuItem` models, importer, search and detail endpoints, and place frontend. The Prisma client is generated into `src/generated/prisma` so it is compiled with the application; the `.gitignore` and `.prettierignore` entries were updated for that path. Overnight opening-hours evaluation uses a separate previous-weekday window (`minute < endMinute - 1440`) because an overnight period ending after midnight is expressed in the previous day's minute space. Search pagination happens in the service after domain filtering, not in SQL: applying a SQL limit earlier could produce short pages after ineligible or closed places are removed. The detail route is blocking (`instant = false`) so an unknown place can return `404` before the response starts.

**Rejected:** SQL pagination before domain filtering; an exact SQL opening-hours filter that would duplicate domain logic; defaulting missing opening hours, ticket prices, or menus instead of excluding the place; adding `ticket_price_vnd` to menu-item prices; parsing weekdays or times from arbitrary strings; and implementing LLM, agent-tool, group, budget, weather, or Redis features in this milestone.

**By hand:** Reviewed the implementation and its test coverage, investigated the integration-test environment configuration, and independently reran the PostgreSQL integration suite after setting the correct database connection. Cursor generated the implementation and tests; the team remains responsible for understanding, reviewing, and maintaining them.

**Correction made during final verification:** The first E2E run failed all 74 tests. `PlacesModule` eagerly resolved the Prisma client in its DI factory, so applications importing the module—including the existing Plans E2E tests—failed to boot without `DATABASE_URL`. Repositories now receive a client source function, and the client is created on the first query. A unit test and an E2E test cover booting without a database.

**Known limitation:** Search does not paginate in the database, so it reads the full candidate set (150 places). This is acceptable at the current dataset size but should be revisited if the dataset grows.

**Live verification:** The backend was started against Docker PostgreSQL and the frontend against the API; both were exercised in a browser. The search page returned "9 địa điểm đang mở cửa mon lúc 10:00" for `weekday=mon&time=10:00&category=museum`. The `p001` detail page rendered its weekly schedule (07:30–17:30) and three ticket items. The `p999` unknown-place page rendered the segment 404 in a production build. Overnight behavior was checked against rows with an end time after `24:00`: `p053` (10:00–25:00 every day) was open Monday at 23:30, closed Monday at 09:59, open Tuesday at 00:30 through Monday's period, and closed Tuesday at 01:00. Monday at 00:30 was covered by Sunday's overnight period. `p144` (19:00–02:00) was closed Sunday at 18:59 and open Sunday at 19:00 and 01:30.

## 2026-12-06 — Milestone 2: Groups, invites and caps contract

**Tool:** Claude (claude.ai chat).

**Asked for:** An audit of the existing repository (PA#2 plus Milestone 1), then a contract for accounts, groups, invite links and per-member spending caps, written before any code. Follow-up requests: cap `totalBudgetVnd` at 1 billion VND, say clearly whether an invite can be accepted by one person or many, add tests for inactive members, an inactive owner and invalid JWTs, and add a "leave group" endpoint.

**Kept:** A contract-first order (contract in its own commit, then tests, then code). A single `404 group-not-found` for every group request from someone who is not an active member, so a group's existence is never revealed. A cap route that names the member (`PATCH /groups/{groupId}/members/{userId}/cap`) and answers `403 cap-forbidden` when `userId` is not the caller, even for the owner, so a request to change another member's cap can be tested. A multi-use invite link (7 days, revocable) because one link is shared with the whole group. Invite tokens are stored only as a hash. `totalBudgetVnd` from 1 to 1,000,000,000. The effective cap is the lowest cap among active members.

**Changed:** The audit found that the repository had no sign-in at all (only a JWT verifier), so the contract adds register and login. Claude first allowed the owner to leave the group and then pointed out the consequence: an owner who leaves with no valid invite would leave the group with nobody able to manage it. We decided that the owner cannot leave (`409 owner-must-transfer`) and that transferring ownership is out of scope for PA#3. After this decision the "inactive owner" state can no longer be created through the API, so its tests seed that state directly and are kept as a safety net. Email addresses are trimmed and lower-cased, so two addresses that differ only in case are one account. Tokens last 12 hours and carry no claim except the standard ones.

**Rejected:** A cap route that only exists for the caller (`/members/me/cap`), because there would be nothing to send when testing "change another member's cap". An owner override of other members' caps. Single-use invites. Letting the owner leave and accepting a group that can no longer be managed. Changing the existing PA#2 plan code or its 56 tests during this milestone (the Save endpoint is connected to real groups in Milestone 5).

**By hand:** Read and edited the contract, made the owner-leave decision, and asked the product owners and lecturer nothing yet because the dev set is published on 7 December and the cap rule in the rubric ("lowest cap in the group") was enough to start.

**Known limitation:** Owners cannot leave or delete a group in this version.

**Evidence:** `docs/contract/groups-contract.md` · contract commit cc5b599. PR https://github.com/Triszz/ai-travel-planner/pull/20.

## 2026-12-06 — Milestone 2: Auth (register, login, token issuing)

**Tool:** Claude (claude.ai chat). Claude wrote the tests and the code; it ran them in a sandbox with a stubbed Prisma client because the sandbox could not download Prisma engines, so the team re-ran everything on its own machine.

**Asked for:** Tests first for register, login and RS256 token issuing, then the implementation, then a manual check procedure.

**Kept:** Test commit before code commit, with stubs that throw `not implemented` so the new tests failed for the right reason. Passwords hashed with `node:crypto` scrypt and a random salt, and `jose` for signing, so no new dependency. Login returns the same `401 invalid-credentials` body for an unknown email and for a wrong password, and for an unknown email it still runs one password comparison against a well-formed dummy hash so the response time does not reveal which emails exist. Unknown body fields such as `id` or `role` are ignored. Tokens contain only `iss`, `aud`, `iat`, `exp` and `sub`. Authentication tests run on every endpoint listed in `test/support/protected-endpoints.ts` with real keys, so a later endpoint without a guard fails a test.

**Changed:** The first wiring created the real token issuer when `AuthModule` started. That made the existing `plans.module.spec.ts` fail, because it boots the module without a signing key. We did not edit that test (and removed a change Claude had made to `createTestApp`). The issuer is now created on first use (`LazyAccessTokenIssuer`), the same idea we used for the Prisma client in Milestone 1, and `main.ts` calls `warmUp()` so the server refuses to start with a missing or invalid `JWT_PRIVATE_KEY` or `JWT_ACCESS_TTL_SECONDS`. Claude added Unicode (NFKC) normalisation of passwords, which we had not asked for, so that Vietnamese passwords typed in composed or decomposed form match (test `HASH-08` was added in the same commit as the code). When the new tests were first run, 16 JWT tests were already green because the guard and verifier come from PA#2; we kept them as regression tests for the real verifier.

**Rejected:** A fake issuer in the shared test app to make old tests pass; editing or loosening any existing test; storing or logging plain passwords; putting the email or display name in the token; a different message for an unknown email than for a wrong password; refresh tokens (the 12-hour access token is enough for PA#3).

**By hand:** Ran lint, format, type-check and the unit and E2E suites on our machine. Before the code commit the unit suite showed 103 failed and 232 passed, and the E2E suite showed 16 failed, 97 passed and 11 skipped, which matched the expected state (new tests red, existing tests green). Generated an RSA key pair and set `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `JWT_ISSUER` and `JWT_AUDIENCE` in `apps/api/.env` (not committed). Then checked by hand: register (201), login (200), wrong password and unknown email (the same 401), duplicate email in another case (409), a 7-character password (400), a login token accepted by a protected endpoint (404 `plan-not-found`) and the same call without a token (401), and the server stopping at start-up when the private key is missing, malformed, or the token lifetime is invalid.

**Known limitation:** Users are stored in memory until the Prisma repository is added with the database migration, so accounts are lost when the server restarts. `main.ts` has no automated test; it was checked by hand.

**Evidence:** test commit 05bb5bd · code commit 5a79fae · fail-fast commit 14780e3 · PR https://github.com/Triszz/ai-travel-planner/pull/21.

## 2026-12-06 — Milestone 2: Database migration for users and groups

**Tool:** Claude (claude.ai chat). Claude drafted the Prisma models and checked the generated SQL by reading it. It could not run Prisma in its sandbox (the Prisma engine could not be downloaded), so the team generated and ran the migration on its own machine.

**Asked for:** The tables needed to store accounts, groups, members and invite links, following `docs/contract/groups-contract.md` and the conventions of the existing `Place` models.

**Kept:** The same style as Milestone 1: PascalCase models, camelCase fields, no `@@map`, integer VND for money, and plain `String` fields for `role` (`owner`, `member`) and `status` (`active`, `inactive`) instead of database enums. `GroupMember` has the primary key `(groupId, userId)` and a nullable `spendingCapVnd` (null means no cap set). `GroupInvite` stores only the SHA-256 hash of the token (`tokenHash`, unique), never the token. Deleting a group deletes its members and invites; deleting a user deletes that user's memberships. `Group.ownerId` is `ON DELETE RESTRICT`, so deleting an owner cannot silently delete a whole group.

**Changed:** The first draft of the contract had no `role` on a member, so `GroupMember.role` was added to the schema. The SQL was generated by `prisma migrate dev`, not written by hand. We compared it with the design: it creates four tables, four indexes and four foreign keys, contains no `DROP`, and does not touch `Place`, `PlaceOpeningPeriod`, `MenuItem` or the `init_places` migration.

**Rejected:** Writing the migration SQL by hand (it could drift from what Prisma expects). Adding `CHECK` constraints by editing the generated file; ranges (budget 1 to 1,000,000,000, cap 0 to 1,000,000,000) and the allowed `role` and `status` values are validated by the API as the contract says, and database constraints can be a separate migration later. Database enums for `role` and `status`. Cascading deletion from a user to the groups they own. `prisma migrate reset` or `db push` (AGENTS.md forbids them on a shared database). Changing the existing `init_places` migration.

**By hand:** Started the Docker PostgreSQL, pasted the new models at the end of `schema.prisma`, ran `prisma migrate dev` and reviewed the generated `migration.sql`. Opened the change as its own pull request because Prisma schema and migrations are an "ask first" area in AGENTS.md, so the other member reviews them before merge.

**Known limitation:** The database does not enforce the value ranges or the `role` and `status` values. Only the API does, so a row written outside the API (for example, by hand in SQL) can break those rules. Also, `id` and `updatedAt` have no database default (Prisma fills them in the application), so hand-written SQL must supply them.

**Evidence:** migration commit d619427 · PR https://github.com/Triszz/ai-travel-planner/pull/22.

## 2026-12-07 — Milestone 2: Users stored in PostgreSQL

**Tool:** Claude (claude.ai chat). Claude wrote the tests and the code; it could not run PostgreSQL or Prisma in its sandbox, so it ran the unit and HTTP tests with a stub of the generated Prisma client, and the team ran the integration tests on its own machine.

**Asked for:** Replace the in-memory user repository with a PostgreSQL one, tests first, without changing existing tests.

**Kept:** Three commits: a shared `DatabaseModule`, then tests, then code. A unit test with a fake client (`PRU-*`, runs in CI) and a separate integration test with the real database (`PRI-*`, skipped when no database is reachable). The unique index on `email` is the final guard against two registrations of one address, and Prisma's `P2002` error becomes `EmailAlreadyExistsError`. The user id and date are never taken from the caller. HTTP tests keep the in-memory repository, so CI needs no database.

**Changed:** The first idea was to let `AuthModule` create its own Prisma client; this would have opened a second connection pool next to the one in `PlacesModule`, so both now import `DatabaseModule`. We kept the client provider where it already was (`places/repositories/`) instead of moving it, so the existing places tests did not have to change their imports.

**Rejected:** Editing any existing test or its imports; creating a second Prisma client; running `prisma migrate reset` to fix the places integration test; detecting a duplicate with "find, then create" (two simultaneous requests could both pass the check).

**By hand:** Confirmed the new tests were red before the code (`PRI-01` to `PRI-06` failed with `not implemented`) and green after. Registered an account, restarted the server and logged in again; looked in the table to confirm the email is stored in lower case and the password hash is hex; registered one email three times at once (one 201, two 409).

**Known limitation:** The integration tests are not run by CI (it has no PostgreSQL), so they must be run on a developer machine. `PrismaClientProvider` still lives under `places/`, although it is now shared.

**Evidence:** commits 7763526, 32907f2, 386d6c8 · PR https://github.com/Triszz/ai-travel-planner/pull/23.

## 2026-12-07 — Milestone 2: Groups (create, read, change total, leave)

**Tool:** Claude (claude.ai chat). Claude wrote the tests and the code. It could not run PostgreSQL or Prisma in its sandbox, so it ran the unit and HTTP tests with a stub of the generated Prisma client, and the team ran the integration tests on its own machine.

**Asked for:** Tests first, then the code, for creating a group, reading it, changing its total (owner only) and leaving it, following `docs/contract/groups-contract.md`.

**Kept:** A user who is not an active member always gets the same `404 group-not-found`, so a stranger cannot tell a real group from one that does not exist (also for a malformed id, an inactive member and an inactive owner). A fixed order of checks (PATCH: member, owner, body; leave: member, body, owner), with a test for each order. The caller comes only from the verified token; an `ownerId` or `id` in a body is ignored. A group and its owner member are created in one nested write, so a failure leaves nothing behind (integration test `PGI-06`). The owner cannot leave (`409 owner-must-transfer`).

**Changed:** Claude first added `findByIds` (needed to show member names) to `UserRepository`. That broke the fake repositories in the existing `AuthService` tests, which would have meant editing those tests. We kept the interface as it was and added a separate `UserDirectory` interface for this one need. The new store is called `GroupStore` because the PA#2 code already has a read-only `GroupRepository` (used by Save), which we did not touch.

**Rejected:** Editing any existing test. Changing the PA#2 `GroupRepository` or `PlansModule` before Milestone 5. Taking the owner or the user from the request body. Returning emails or password hashes in a group. Checking the body before the membership (it would tell a stranger that a group exists).

**By hand:** Ran lint, format, type-check, the unit and HTTP tests and the integration tests on our machine. Confirmed the new tests were red before the code and green after it. (If the team also ran the places integration test after `npm run import:dataset`, say so here.)

**Known limitations:** The owner cannot leave or delete a group and ownership cannot be transferred. `LEAVE-06`, `LEAVE-07` and `INACT-02`, `05`, `06`, `07` are done with invites, caps and the validator. The small helper that builds the "invalid request body" problem exists twice (`auth.validation.ts` and `groups.validation.ts`) and could be shared later. CI does not run the integration tests.

**Evidence:** commits 56e4642, d23e066, a5649c9 · PR https://github.com/Triszz/ai-travel-planner/pull/26

## 2026-12-08 — Milestone 2: Invites (create, revoke, accept)

**Tool:** Claude (claude.ai chat). Claude wrote the tests and the code. It could not run PostgreSQL or Prisma in its sandbox, so it ran the unit and HTTP tests with a stub of the generated Prisma client, and the team ran the integration tests on its own machine.

**Asked for:** Tests first, then the code, for invite links: the owner creates and revokes them, and any signed-in user can accept one. Follows `docs/contract/groups-contract.md`, section 4.

**Kept:** A multi-use link (7 days) because one link is shared with the whole group. The token is 32 random bytes in base64url and is shown once; only its SHA-256 hash is stored. An unknown, expired, revoked or malformed token gives exactly the same `404 invite-not-found`, and a malformed token never reaches the database. An invite is valid while the time is before `expiresAt` and expired from that moment on. Accepting twice, even at the same moment, leaves one member (one upsert, retried once on a unique-key collision). A member who left comes back with the same role and cap, and an inactive owner comes back as the owner. Nobody can become the owner through an invite.

**Changed (after CI):** CI failed on the type-check in `prisma-group.store.ts`. The `include` object was declared `as const`, which made its `orderBy` list read-only, but Prisma's type needs a normal list; the group queries then also lost the type of `members`. We changed it to `satisfies Prisma.GroupInclude` (without `as const`). Claude could not see this error because its sandbox used a stand-in for the generated Prisma client; the real types exist only on our machines and in CI. No test was changed.

**Rejected:** Single-use invites. Storing or logging the token. Telling an expired invite apart from a revoked or unknown one. Letting the accept request choose a role or a user. Editing any existing test.

**By hand:** Ran lint, format, type-check, the unit and HTTP tests and the integration tests on our machine. Confirmed the new tests were red before the code and green after it. Looked at the integration test where the same user accepts five times at once and left exactly one member.

**Known limitations:** An owner cannot leave or delete a group, so a group cannot lose its owner; ownership cannot be transferred. There is no limit on how many people can use one link, and no endpoint to list invites. CI does not run the integration tests.

**Evidence:** commits bc3bc41, eb6cc71, 1de988b. PR https://github.com/Triszz/ai-travel-planner/pull/28

## 2026-12-09 — Shared data and evaluator in the repository

**Tool:** Claude (claude.ai chat).

**Asked for:** Read the lecturer's evaluation package (version of 2026-12-10) and check our data against it.

**Kept:** `eval.mjs` and the dev-set files exactly as published; SHA-256 values recorded in `docs/DATA-VERSION.md`.

**Changed:** Our dataset came from an earlier export (3 December), and `eval.mjs --check-data` rejected it with 150 errors (`checked_at` missing). Claude downloaded the product owners' repository at commit `50d277c`, compared the two versions (same hours, prices, menu and travel times; only extra fields and three descriptions differ) and ran our importer's parser on the published data (150 places, 602 items). We replaced the data with the published one. We also reversed the earlier decision not to track the data in Git, because the rubric compares the files in our repository.

**Rejected:** Editing `eval.mjs` or the data to make a check pass; keeping the old export; changing the importer before we need to.

**By hand:** Copied the files, compared the SHA-256 values and ran `eval.mjs --check-data`.

**Evidence:** commit `69be004` · PR https://github.com/Triszz/ai-travel-planner/pull/29.

## 2026-12-10 — Milestone 2: Member caps (own cap only) and authorization tests

**Tool:** Claude (claude.ai chat). Claude wrote the tests and then the code. Its sandbox had no `node_modules` and no network, so it **did not run any test, lint or type-check**; the team ran them on its own machine (fill in the result below before submitting).

**Asked for:** Tests first, then the code, for `PATCH /groups/{groupId}/members/{userId}/cap` (`docs/contract/groups-contract.md`, section 5), the effective-cap rule (invariant 5, `LEAVE-06`), and API tests for authorization: nobody sets another member's cap, a stranger or inactive member gets 404, identity only from the token.

**Kept:** The caller is taken only from the verified token. The path `{userId}` must equal the caller, so the owner has no override (`403 cap-forbidden`). Order of checks: member (404), path user is the caller (403), body (400). A cap is an integer from 0 to 1_000_000_000 or `null`; 0 is a real cap. `effectiveCapVnd` is a pure function (lowest non-null cap among active members) that the validator will use in Milestone 5. The new endpoint is added to `PROTECTED_ENDPOINTS`, so the existing JWT matrix (`JWT-01` to `JWT-07`, `JWT-11`) now runs against it too.

**Changed:** Prettier reported formatting problems in three of the new test files (`effective-cap.spec.ts`, `member-cap.service.spec.ts`, `caps.e2e-spec.ts`); we ran Prettier on those files only and committed it separately (`style(api)`). The e2e test `CAP-04b` then failed: it compared the whole 404 body, including `instance`, which is the request path and so differs for each group id. The test was wrong and the API was right, so we removed `instance` from the comparison (as `traceId` already was) in its own commit. The 404 `type`, `status`, `detail` and `code` are still compared exactly. The commits were created with the author `dev`; we rewrote the author to our own names before pushing, since no branch had been pushed yet.

**Rejected:** Editing any existing test. Letting the owner change another member's cap. Reading a user id from the body. Answering a stranger with `403` (it would reveal that the group exists). Putting the effective-cap rule inside the controller.

**By hand:** Ran `format:check`, `lint`, `typecheck`, `npm test` and `npm run test:e2e --workspace=api` on our machine; all passed after the two fixes above. Read `git diff` after Prettier to confirm that only line breaks and indentation changed.

**Known limitations:** The Prisma store for `setMemberCap` is tested only with a stub client; there is no integration test against PostgreSQL yet. The cap is not yet used by a validator (Milestone 5).

**Evidence:** commits `6268a5b`, `92df32b`, `06849d8`, `e3570e8` · PR https://github.com/Triszz/ai-travel-planner/pull/30

## 2026-12-11 - Milestone 2: PostgreSQL integration gate and invite accept/revoke concurrency

**Tool:** Cursor (Grok/Claude). The assistant wrote the tests and the code, ran the PostgreSQL integration suite locally against PostgreSQL 17.12 (Docker, isolated `ai_travel_planner_test` database) and reported the results below. The team reviews and maintains the changes.

**Asked for:** Close the M2 gaps of the Phase 1 audit: run the integration suite against a real database, make it fail instead of silently skipping, add member-cap persistence tests, fix the invite accept/revoke race, and run the integration suite in CI.

**Kept:** The existing architecture (stores behind interfaces, Prisma client source, ProblemDetails errors). `REQUIRE_INTEGRATION=1` is the strict switch: without it, a missing database still skips the suite for developers; with it, a missing or unreachable database fails the run. The fix for the race keeps the token-hash lookup and adds one atomic store operation, `joinGroupThroughInvite`, which locks the invite row (`SELECT ... FOR UPDATE`) inside a single transaction before it checks validity and joins.

**Changed:** The integration suite now runs serially (`fileParallelism: false`): all specs share one database, and `PGI-06` counts rows globally, so parallel files made it flaky. `PGI-06` was observed failing once that way and passing serially.

**Rejected:** An application-level mutex (it does not protect a second API instance). A second read of the invite before joining (a revoke can still slip between the read and the write). Mocking Prisma for persistence evidence. Converting a `null` cap to `0`.

**By hand:** Ran the unit, E2E and integration suites, `format:check` and `typecheck`. Lint is blocked on the Windows host by the `tsgolint` native binary; plain `oxlint` reports no findings (see the Phase 2 report).

**Known limitations:** Remote CI evidence is pending until the branch is pushed. Lint (`oxlint --type-aware`) could not be executed on the Windows host.

**Evidence:** commits `58ab3b6`, `bc632a8`, `5b9870c`, `bbe807f`, `b372d96`, `27fbf23`.