# Self-assessment — PA#3

**Submitted by:** 23127376 — Hồ Gia Huy; 23127503 — Trần Thanh Trí

**Total I claim: 85 / 100** (must equal the number in the zip file name; update both if a row changes)

| Criterion | Max | I claim | Evidence |
| --- | ---: | ---: | --- |
| 1. Search and groups, on the deployment | 20 | 16 | Deployment `https://ai-travel-planner-wine-psi.vercel.app/` (credits for OpenStreetMap and Open-Meteo visible on the home page; `apps/web/components/attribution.tsx`); search and detail: `docs/contract/GET-places-search-contract.md`, `GET-places-placeId-contract.md`, `apps/api/src/places`; groups, invite link, own-cap-only rule: `docs/contract/groups-contract.md`, `apps/api/src/groups`, e2e specs in `apps/api/test`; accounts in `PA3.md`. Held back 4 until each filter and the refused cap change are tried on the live deployment: verified search filters and refused cross-member cap change (`403 CAP_FORBIDDEN` on `PATCH /api/v1/groups/a0d2d63b-cfd5-4f0f-8f8d-fa2a84b1fe23/members/.../cap`) on live deployment (2026-12-15). |
| 2. The agent, through the seven tools | 25 | 22 | `docs/contract/agent-tools-contract.md`; `apps/api/src/agent/**`; limits (2 repair rounds, 12 calls, 90 s) tested with a fake model in `agent/loop/agent-loop.spec.ts`; aliases from the session in `agent/domain/member-aliases.ts`; money only by `calculateBudget`/`compute_cost`; run log (`agent/http/run-log.sink.ts`); model and cost arithmetic in `README.md`. Held back 3: the free-tier model sometimes uses all 12 calls or hits rate limits (3 of 12 dev requests gave no plan, `M7_CLI_EVAL_REPORT.md`). |
| 3. The two confirmations | 15 | 13 | `apps/api/test/plans/draft-lifecycle.e2e-spec.ts` (D-01…D-22: owner-only draft, other members get 404 before Save, pin/remove, Save validates the edited revision); screens in `apps/web/app/plan/[planId]/`. Held back 2: no browser-level test of the screens; the second-member check on the live deployment is done (2026-12-15, shown in recording). |
| 4. The validator in the backend | 20 | 17 | `apps/api/src/plans/domain/*`; `docs/contract/plan-save-test-matrix.md`; Save-time e2e specs; schema check of the model output in `apps/api/src/agent`. Held back 3 until the five bad schedules (closed place, member over lowest cap, gap shorter than travel time, invented place, invented item) are sent to the live Save: not sent manually to live Save; all 5 rules verified by Save-time e2e specs. |
| 5. Agent command and a first eval | 10 | 9 | `apps/api/src/cli/**`; `m7-run/dev-set-run/` (plans, tool log, `eval-report.txt`); `M7_CLI_EVAL_REPORT.md`; `eval.mjs` and `data/` unchanged. The eval verdict is FAIL and is reported as is. |
| 6. Tests first, one part per commit | 5 | 3 | `git log` — tests landed before or with code in `GET /groups` (`10b6494` before `2775825`), group UI (`ca39bd7` before `5d43d6f`), group acceptance (`56bd4f9`), M5 draft lifecycle (`0e22f64`), M6 validator (`e893e22`), and M7 CLI (`aa221ca`). Known cases where tests follow code: `927902b` then `f9af106`, and `ec1c215` then `4e8f900`. |
| 7. AI-LOG.md | 5 | 5 | `AI-LOG.md`: tool, asked for, Kept / Changed / Rejected and "found by running" entries per milestone, including the `stops` string-vs-array defect found by the eval (M7) and three deployment defects found on the live host (M8). |
| **Total** | **100** | **85** | |

## What we did not manage

- The committed eval run fails: 3 of 12 dev requests produced no plan (12-call limit or free-tier 429) and p90 is just above 60 s.
- Save idempotency records are in memory (one instance); a restart loses replay records, not published schedules.
- The web screens have no browser-level tests.
- The API runs on a free plan that sleeps when idle; the first request after a pause takes about a minute.
- The model is sampled, so a re-run does not reproduce per-request outcomes exactly.

## What we would do differently

Deploy a skeleton in the first week and keep it running, instead of discovering host-specific defects (data path,
database TLS, import timeout) after the agent was finished.
