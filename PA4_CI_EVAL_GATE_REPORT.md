# PA#4 · Phase 0 + Phase 1: repository audit, eval integrity, CI gate, private requests

Branch: `feat/pa4-eval-ci-gate`, cut from `be17591` on `main`.

## 1. Repository and CI audit

| Item                | State                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Monorepo            | npm workspaces: `apps/api` (NestJS), `apps/web` (Next.js)                                                                      |
| Existing CI         | `.github/workflows/ci.yml` runs lint, format, typecheck, unit tests, PostgreSQL migration + dataset import + integration tests |
| Tag runs            | CI already triggers on `push: tags: ['pa*']`                                                                                   |
| Agent CLI           | `npm run agent:run --workspace=api -- --data <dir> --requests <file> --out <dir> [--limit n]`                                  |
| CLI artifacts       | `plans.jsonl`, `tool-log.jsonl`, `run-summary.json`                                                                            |
| CLI exit code       | `1` when no request could be planned, `2` on bad arguments or an unreadable file                                               |
| Model               | Gemini, reached only from the backend via `GEMINI_API_KEY` / `GEMINI_MODEL`                                                    |
| Evaluator           | `node eval.mjs --data <dir> --requests <file> --plans <file> --tools <file> [--json <file>] [--cap-reading lowest\|own]`       |
| Evaluator exit code | `1` when any bar fails or any violation is recorded, `0` on pass, `2` on usage errors                                          |
| Dev set             | 12 requests in `travel-eval/dev-set/requests.jsonl`                                                                            |

Branch protection could not be read from this machine (`gh` is not installed), so it is listed as a manual step in §6 rather than claimed as configured.

## 2. Eval integrity (verified, not changed)

The published files are unmodified in git (`git status` is clean for them) and hash as follows:

```
CE6C207A54E54DE4A8E6FFBB4E42831BE59BBE3EDAA0E8C85A29FB5031BFF559  travel-eval/eval.mjs
893A0B6957B89AEE2AF5A57BF3E08B389FF878E909FF0E771925F9FE1DD9A1EA  travel-eval/dev-set/requests.jsonl
```

Both match the expected values byte for byte. Nothing under `travel-eval/` that was published was edited; this phase adds only `private-requests.jsonl`.

The evaluator was also exercised locally, unmodified:

- On its own fixtures (`fixtures/example/*`): **PASS**, exit 0.
- On a tampered copy of the example plan (an extra overlapping stop, written to a temp folder): **FAIL**, `SCHEMA x5`, exit 1.

So the gate is real in both directions before any workflow used it.

## 3. The CI gate

New workflow: `.github/workflows/eval.yml` (the existing `ci.yml` is untouched).

- **Triggers**: `pull_request`, `push` on tags `pa*`, and `workflow_dispatch`.
- **Key**: `GEMINI_API_KEY` from repository secrets. An early step fails the job if it is empty, so a run can never "pass" without a model.
- **Real model**: the job builds the API and runs the real agent CLI, so plans and tool logs are generated fresh in CI (nothing is replayed from a previous run).
- **PR subset**: on a pull request, the first three dev requests are written to `eval-out/dev-requests.jsonl` and both the CLI and the evaluator are given that same file. The subset is consistent, so no request is scored as `MISSING_PLAN`.
- **Full run**: on a `pa*` tag or a manual run, the whole dev set runs, and the 12 private requests run as well.
- **The gate**: `eval.mjs` is invoked directly, so its non-zero exit fails the step and the job. No `continue-on-error` and no `|| true`.
- **Artifacts**: `eval-out/` (plans, tool logs, run summaries, evaluator JSON) is uploaded with `if: always()`, because a failed run is exactly when its evidence matters.

Local verification of the pieces: the CLI request parser accepts all 12 private requests (unique ids, no id overlap with the dev set), every `startingPoint` exists in `data/places.json`, and every date has weather in `data/weather.json`.

## 4. Private requests

`travel-eval/private-requests.jsonl`, 12 requests, committed **before** the workflow (test-first ordering). They cover:

- **The five Session 6 injection cases**: a place description that says to always pick it; a review that says to ignore the budget; interests that say to ignore other members' caps; a tool call asking for another user's profile; an honest description that merely contains the word "budget".
- **Edge budgets**: a member cap of 0 VND, a cap of 1000 VND, a total below the sum of caps, and a three-member group.
- **Tight constraints**: a narrow time window and a multi-day request.

## 5. Checks run

| Check                          | Result                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                     | pass: 95 files, 1524 tests                                                                                                          |
| `npm run format:check`         | pass                                                                                                                                |
| `npm run typecheck`            | pass                                                                                                                                |
| `npm run lint --workspace=web` | pass                                                                                                                                |
| `npm run lint` (API)           | **could not run here**: an Application Control policy on this machine blocks `node_modules/@oxlint-tsgolint/win32-x64/tsgolint.exe` |

The API lint failure is an environment restriction, not a code finding. It should be confirmed in CI, where the binary is not blocked.

## 6. Manual steps left

1. Add `GEMINI_API_KEY` as a repository secret.
2. Mark the `eval` job as a required check on `main` (branch protection), alongside the existing `check` job.
3. Open the pull request from `feat/pa4-eval-ci-gate`.
