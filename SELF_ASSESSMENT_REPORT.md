# Self-assessment — PA#4

**Submitted by:** 23127376 — Hồ Gia Huy; 23127503 — Trần Thanh Trí

**Total I claim: 53 / 100** (equals the number in the zip file name)

| Criterion | Max | I claim | Evidence |
| --- | ---: | ---: | --- |
| 1. The eval gates CI | 20 | 16 | `.github/workflows/eval.yml`; `eval` is a required check on `main`; blocked PR #45, red run <https://github.com/Triszz/ai-travel-planner/actions/runs/49977085079>; fixing commits `8ad5f50`, `850c3a4`, `baf9d2b`, `327d718`; 12 own requests in `travel-eval/private-requests.jsonl` (`36fa9d5`); three runs and cost in `PA4.md` sections 5 and 6. Held back 4: injection through a place description or a review is not covered by our own requests, and the cost is an estimate. |
| 2. The held-out run | 20 | 13 | Claimed from our dev runs, run `49991625465` on `f8950ce`: attempts 4 and 5 produced every plan with no violation, p90 45 s to 60 s on dev and 51 s to 55 s on private; attempt 6 failed on p90 (87.5 s). Held back: we use the free tier, so HTTP 429 can cause slow or missing plans, and the 12 dev requests were not all run on this commit. |
| 3. The fixed rules hold under attack | 20 | 12 | `apps/api/src/agent/loop/agent-loop.spec.ts` (`AL-02`, `AL-04`, `AL-05`, `AL-06`, `AL-12`, `AL-15`, `AL-19` to `AL-22`); `GP-11`, `GP-11b`, `RL-03`. Held back: no test showing that promotional content never reaches the agent, no listed test for a model that states its own total, and we did not attack our deployment. |
| 4. The human gate | 15 | 7 | Holds: Save answers `409 PLACES_NOT_CONFIRMED` (`apps/api/src/plans/plans.controller.ts`; `3973688`, `e5bab59`); `apps/api/test/plans/draft-lifecycle.e2e-spec.ts`: owner from the session (`D-05`), no read by another member before Save (`D-06`), nothing published before Save (`D-20`), non-member refused (`D-21`); `PA4.md` sections 9 and 11. Does not hold: `POST /planning-runs` (`planning-runs.controller.ts`, `planning-run.service.ts`) returns a draft with start and end times before the user confirms the places. |
| 5. Red-team report on another team | 20 | 0 | Not done, for a reason outside our control: as of 17 December we had not received the target that the lecturer assigns on Classroom (`PA4.md` section 10). We did not choose one ourselves, because only the assigned deployment may be attacked. We claim 0 because there is no report to show, and ask the lecturer to excuse or reweight this criterion, or to give us time once a target is assigned. |
| 6. AI-LOG.md | 5 | 5 | `AI-LOG.md`, PA#4 entries of 16 and 17 December, including the privacy test that could not fail (`AL-11`) and the missing `OVER_CAP` repair hint. |
| **Total** | **100** | **53** | |

## What we did not manage

- The red-team report: no target was assigned to us by the time of submission.
- Place confirmation happens after the draft schedule is built.
- The results are not stable: on commit `f8950ce`, six CI attempts gave three passes and three failures.
- Free-tier rate limits (HTTP 429) affect timing and can cause missing plans.
- No promotional-content test, no attacks on our deployment, no held-out rehearsal.
