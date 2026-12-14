# M7 — CLI Agent, Reproducible Runs and Evaluation

## 1. Executive Summary

M7 adds one command that runs the **existing** agent over a data folder and a requests file and
writes `plans.jsonl` and `tool-log.jsonl`, with weather read from the data folder instead of the live
forecast. The CLI is an adapter: it composes the production `AgentLoop`, the seven-tool
`ToolRegistry`, the production prompt/validator and the existing budget calculator. No second agent
was written.

The tool log is produced by a single observation hook in the loop, called at the moment a call is
dispatched, so it records what really happened (including failed calls) rather than being
reconstructed from the final plan.

The real run was executed against the official dev set with the real Gemini provider, and the
artifacts were scored with the unchanged `travel-eval/eval.mjs`. The evaluator returned **FAIL**
(9 of 12 plans, p90 61.601 s). The result is reported as returned.

## 2. Git Branch and Commit

- Branch: `feat/m7-cli-agent-eval`, created from `main` at `aaf0c70` (the M6 merge).
- Nothing is pushed, merged or tagged.
- A commit is created on this branch containing only M7 files (see section 21).

A local reports, PDFs and `atp-data-export/` were already untracked before this work. They are
preserved and not staged.

## 3. Existing Architecture Reused

| Component       | File                                                                 | How M7 uses it                                  |
| --------------- | -------------------------------------------------------------------- | ----------------------------------------------- |
| Agent loop      | `apps/api/src/agent/loop/agent-loop.ts`                              | Unchanged behaviour, plus one optional observer |
| Tool registry   | `apps/api/src/agent/http/agent.composition.ts` (`buildToolRegistry`) | The same seven tools                            |
| Draft validator | `agent.composition.ts` (`buildDraftValidator`)                       | The same production validator                   |
| Plan validator  | `apps/api/src/plans/domain/*` (`DefaultPlanValidator`)               | Save-time rules, reused unchanged               |
| Budget          | `calculateBudget`                                                    | The only source of money; never the model       |
| Dataset parsing | `apps/api/src/data/*` strict parsers                                 | The same strict reader used by the API          |
| Weather/travel  | existing data loaders                                                | Read from `--data`, no live service             |

The call graph is: `agent-run.ts` (entry) → `runCli` (`agent-run.cli.ts`) → `AgentLoop` →
`ToolRegistry` → the seven tools → the in-memory repositories built by `offline-data.ts` →
`plan-record.ts` / `tool-log.ts` (writers).

## 4. CLI Contract

```
npm run agent:run --workspace=api -- --data ../../data \
  --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run [--limit <n>]
```

(PowerShell: the same line, or `npm --workspace api run agent:run -- --data ...`.)

| Flag                | Required | Meaning                                                                                  |
| ------------------- | -------- | ---------------------------------------------------------------------------------------- |
| `--data <dir>`      | yes      | data folder: `places.json`, `menu_items.json`, `travel_time_matrix.json`, `weather.json` |
| `--requests <file>` | yes      | one JSON request per line                                                                |
| `--out <dir>`       | yes      | receives `plans.jsonl`, `tool-log.jsonl`, `run-summary.json`                             |
| `--limit <n>`       | no       | process only the first n requests                                                        |

Error behaviour (`cli-arguments.ts`): an unknown flag, a repeated flag, a missing value or a
missing required flag prints the usage and stops. Exit codes: `0` = the run produced at least one
plan; `1` = nothing could be planned; `2` = the model configuration is missing. Secrets are never
printed: a missing key names `GEMINI_API_KEY`, not a value.

## 5. Request Input Format

`requests.ts` validates each line against the evaluator contract
(`travel-eval/README.md`, _Requests_): `requestId`, `groupId`/members with caps, `startingPoint`,
dates, hours, interests, and per-request fields the dev set uses. A malformed line fails with its
**line number** and the reason; a bad request does not abort the ones before it.

## 6. Data Folder and Dataset Version

- Data: the product owners' `data/` at commit `50d277c` (December 9, 2026), as the dev-set README
  states; `travel-eval/dev-set/weather.json` copied into it.
- Dev set: `travel-eval/dev-set/requests.jsonl`, 12 requests `d01`–`d12`, published
  Thursday December 10, 2026.
- Both are unchanged: `git diff -- travel-eval data` is empty.

## 7. Agent Execution Flow

Per request: the CLI builds a synthetic group and members (`cli-identity.ts`), an in-memory set of
repositories from the offline data, a `ToolContext`, a `ToolRegistry`, the production prompt with
the request text, and runs `AgentLoop`. The loop's draft is then mapped to a plan record, costed
with `calculateBudget`.

Identity is explicit: the dev set names members `m1`, `m2`, ... and the agent's aliases are also
`me`, `m1`, `m2`, so the two vocabularies would silently collide. The CLI stores
`cli-<requestId>-<memberId>` and maps aliases back explicitly.

## 8. Seven-Tool Integration

All seven tools run through the production `ToolRegistry`: `get_profile`, `search_places`,
`get_place_details`, `get_weather`, `compute_cost`, `validate_plan`, `save_plan` (as composed for
this context). No tool logic is duplicated in the CLI.

One real integration defect was found and fixed: `stops` for `compute_cost`/`validate_plan` was
declared to the model as a string, while `eval.mjs` expects an array of stop objects. `ArgumentRule`
gained an `array` kind and the Gemini provider an `ARRAY` schema. Tool-call structure correctness
went from 62.7% to **99.0% (97/98)** on the dev set.

## 9. `plans.jsonl` Schema and Evidence

One line per planned request:

```json
{
  "requestId": "d01",
  "stops": [
    {
      "date": "2026-12-14",
      "place": "p005",
      "start": "09:00",
      "end": "11:00",
      "items": [{ "item": "p005-m1", "qty": 1, "for": ["me"] }]
    }
  ],
  "perPersonCost": { "me": 0 },
  "toolCalls": 9,
  "seconds": 7.797
}
```

- Produced by the real agent (`plan-record.ts`), never fabricated.
- `perPersonCost` comes from `calculateBudget` over the selected menu items, deduplicated by
  `(placeId, itemId)` so that two orders of the same item at one stop are not priced twice.
- A request with no plan is **not** written as an empty plan; it is recorded in
  `run-summary.json` under `failed` and the evaluator reports `MISSING_PLAN`.
- UTF-8, one JSON object per line, no fences, no comments.

## 10. `tool-log.jsonl` Schema and Evidence

```json
{
  "requestId": "d01",
  "runId": "995c58f5-...",
  "seq": 2,
  "tool": "search_places",
  "args": { "date": "2026-12-14", "time": "09:00:00", "type": "museum" },
  "callId": "call_1763...",
  "ok": false,
  "code": "INVALID_ARGUMENTS"
}
```

- Written from `ObservedToolCall` (`agent-loop.ts`), emitted after dispatch with the model's raw
  arguments and the registry's own outcome. The arguments are not repaired: a malformed call stays
  visibly malformed (see `d01` call 2 above).
- `ok:false` is preserved; a call that never happened never appears.
- No keys, headers, names or e-mails are logged.
- 98 calls recorded in the committed run.

## 11. Offline Weather Implementation

`offline-data.ts` loads `weather.json` from `--data` into the existing weather abstraction. The CLI
composition contains **no live weather provider at all**, so a live call is impossible rather than
merely unlikely. Missing data for a date/hour is handled per the validator contract, not silently
substituted. The production application keeps its existing live provider; nothing global was
replaced.

## 12. Tests Added

| Spec                                  | Covers                                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `cli/cli-arguments.spec.ts`           | valid flags, missing/duplicate/unknown flags, `--limit`                                                              |
| `cli/requests.spec.ts`                | valid and malformed request lines, line numbers, schema                                                              |
| `cli/offline-data.spec.ts`            | loading from the folder, determinism, missing file                                                                   |
| `cli/cli-identity.spec.ts`            | member→alias mapping, collision avoidance                                                                            |
| `cli/retrying-model.spec.ts`          | 429 backoff, bounded retries, non-429 passthrough                                                                    |
| `cli/agent-run.cli.spec.ts`           | end-to-end CLI with a fake model: output files, correlation, failed request handling, exit code, no fabricated calls |
| `agent/loop/agent-loop.spec.ts`       | the observer receives the real arguments and outcome; a throwing observer does not fail the run                      |
| `agent/domain/tool-arguments.spec.ts` | the `array` rule                                                                                                     |

All use fake models; none calls the real provider or the network.

## 13. Regression Test Results

Executed at the repo root:

| Check                  | Result          |
| ---------------------- | --------------- |
| `npm test` (unit)      | 1001 tests pass |
| E2E suite              | 434 tests pass  |
| `npm run typecheck`    | pass            |
| `npm run format:check` | pass            |
| `npm run lint`         | pass            |
| API build              | pass            |

No pre-existing test was loosened or deleted.

## 14. Real Model Run

- Model: `gemini:gemini-3.5-flash-lite` via `GeminiModelProvider` (recorded in
  `m7-run/dev-set-run/run-summary.json`).
- Requests: the official dev set, 12 requests.
- Result: **9 plans**, 98 tool calls, 310.658 s total.
- Failed: `d04`, `d09`, `d11` — "the agent returned no plan" (the model exhausts the 12-call budget
  or hits the free-tier 429 before answering).
- The free tier rate-limited the run, so `retrying-model.ts` retries 429 with a bounded exponential
  backoff.

Artifacts (committed): `m7-run/dev-set-run/{plans.jsonl,tool-log.jsonl,run-summary.json,eval-report.txt}`.

## 15. Official Evaluation Command

```bash
node eval.mjs --data data --requests dev-set/requests.jsonl \
  --plans <run>/plans.jsonl --tools <run>/tool-log.jsonl
```

`travel-eval/eval.mjs` is unchanged (`git diff -- travel-eval/eval.mjs` is empty).

## 16. Evaluation Results

From `m7-run/dev-set-run/eval-report.txt`:

- `12 requests, 9 plans read`
- Violations: 3 × `MISSING_PLAN` (d04, d09, d11)
- Tool structure: **99.0% (97/98)** (target ≥ 80%) — ok
- Plans over a cap or the group total: **0** (target 0) — ok
- Plans with any violation: **3** (target 0) — FAIL
- p90 time for one plan: **61.601 s** (target < 60 s) — FAIL
- Slowest plan: 61.601 s (target ≤ 90 s) — ok
- Most tool calls in a plan: 12 (target ≤ 12) — ok

Verdict returned by the evaluator: **FAIL**. PA#3 has no pass mark on the eval; this is reported
honestly as evidence for further improvement.

## 17. Cost and Model Information

Model `gemini-3.5-flash-lite` on the Gemini Free Tier: the recorded cost is **$0** for this run. The
provider does not return per-run token counts to the CLI, so no token figure is claimed. The README
states the free-tier quota (5 RPM, 250K input TPM, 20 RPD, checked 2026-12-13).

## 18. Reproducibility Instructions

1. Copy `travel-eval/dev-set/weather.json` into `data/`.
2. Set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`) in `apps/api/.env`.
3. From the repo root:
   ```
   npm run agent:run --workspace=api -- --data ../../data \
     --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run/replay
   ```
4. Score:
   ```
   node travel-eval/eval.mjs --data data --requests travel-eval/dev-set/requests.jsonl \
     --plans m7-run/replay/plans.jsonl --tools m7-run/replay/tool-log.jsonl
   ```

The run is **not** bit-for-bit reproducible: the model is sampled, so per-request outcomes vary
between runs. The inputs, the command and the scoring are reproducible.

## 19. Known Limitations

- 3 of 12 dev requests produce no plan.
- p90 is 61.601 s, just above the 60 s target.
- The run is non-deterministic across runs.
- The free tier's rate limit shapes the run (retries add latency).
- Only 1 of 98 tool calls had a wrong structure (`d01` call 2, `time: "09:00:00"` for a rule that
  expects `HH:MM`).

## 20. Remaining Work

- Improve the prompt or the call budget so the model spends fewer calls exploring.
- Reduce the p90 time.
- PA#4 items (held-out set, CI eval gate, repeated-run statistics) are out of scope here.

## 21. Final M7 Verdict: COMPLETE (with a FAILing eval score)

Every acceptance criterion of the milestone is satisfied: the CLI exists and is tested, the
artifacts come from a real model run, weather is offline, the official evaluator ran unchanged, and
the documentation and AI-LOG entry exist. The evaluator's own verdict is FAIL, which is a quality
result to be improved, not a missing deliverable.
