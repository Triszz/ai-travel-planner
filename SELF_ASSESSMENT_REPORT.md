# Self-assessment — PA#3

**Submitted by:** 23127376 — Hồ Gia Huy; 23127503 — Trần Thanh Trí

**Total I claim: 85 / 100** (this must equal the number in the zip file name)

| Criterion | Max | I claim | Evidence |
| --- | ---: | ---: | --- |
| 1. Search and groups, on the deployment | 20 | 16 | `docs/contract/GET-places-search-contract.md`, `groups-contract.md`; `apps/api/src/places`, `apps/api/src/groups`; e2e specs under `apps/api/test`; attribution in `apps/web/components/attribution.tsx`; deployment URL and accounts in `PA3.md`. Held back 4: <FILL after trying every filter on the live deployment>. |
| 2. The agent, through the seven tools | 25 | 22 | `docs/contract/agent-tools-contract.md`; `apps/api/src/agent/**`; limit tests in `agent/loop/agent-loop.spec.ts` (fake model, no network); aliases in `agent/domain/member-aliases.ts`; money only via `calculateBudget`/`compute_cost`; run log in README. Held back 3: free-tier model runs close to the 12-call limit on some requests (see M7 report). |
| 3. The two confirmations | 15 | 13 | `apps/api/test/plans/draft-lifecycle.e2e-spec.ts` (D-01…D-22: owner-only draft, other member gets 404 before Save, pin/remove, Save on the edited revision); web pages under `apps/web/app/plan/[planId]/`. Held back 2: no browser-level test of the screens. |
| 4. The validator in the backend | 20 | 17 | `apps/api/src/plans/domain/*`; `docs/contract/plan-save-test-matrix.md`; Save-time e2e specs; schema check of the model output in `apps/api/src/agent`. Held back 3: <FILL after sending the five bad schedules to the deployment>. |
| 5. Agent command and a first eval | 10 | 9 | `apps/api/src/cli/**`; `m7-run/dev-set-run/` (plans, tool log, `eval-report.txt`); `M7_CLI_EVAL_REPORT.md`; `eval.mjs` and `data/` unchanged. Eval verdict is FAIL (3 missing plans, p90 61.6 s) and is reported as is. |
| 6. Tests first, one part per commit | 5 | 3 | `git log` — several features put tests first in separate commits (`10b6494` before `2775825`, `ca39bd7` before `5d43d6f`, `56bd4f9`), while some earlier/later commits placed code before tests (`927902b` before `f9af106`, `ec1c215` before `4e8f900`) or combined code and tests (`0e22f64`, `e893e22`, `aa221ca`). |
| 7. AI-LOG.md | 5 | 5 | `AI-LOG.md`: tool, asked for, Kept / Changed / Rejected and "found by running" entries per milestone, including the `stops` string-vs-array defect found by the eval. |
| **Total** | **100** | **85** | |

## What we did not manage

- The committed eval run fails: 3 of 12 dev requests produced no plan (12-call limit or free-tier 429) and p90 is just above 60 s.
- Save idempotency records are in memory (single instance); a restart loses replay records, not published schedules.
- The web screens have no browser-level tests.
- The model is sampled, so a re-run does not reproduce per-request outcomes exactly.

## What we would do differently

Deploy a skeleton in the first week and keep it running, instead of deploying after the agent was finished.
