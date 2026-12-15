# PA#3 — AI Travel Planner

Team: 23127376 — Hồ Gia Huy, 23127503 — Trần Thanh Trí

## 1. Deployment

- URL: **<FILL: https://...>**
- Commit shown/deployed: tag `pa3`
- Stack: Next.js (web, server actions only), NestJS (API), PostgreSQL via Prisma. The model key
  (`GEMINI_API_KEY`) exists only in the API container; the web app never calls the API from the browser.

### Test accounts (one group of four members)

They hold no real data. The repository is public, so the spending caps below are deliberately small.

| Member | Email | Password | Role in group | Personal cap (VND) |
| ------ | ----- | -------- | ------------- | ------------------ |
| 1 | <FILL> | <FILL> | owner | <FILL> |
| 2 | <FILL> | <FILL> | member | <FILL> |
| 3 | <FILL> | <FILL> | member | <FILL> |
| 4 | <FILL> | <FILL> | member | <FILL> |

Group name / id: <FILL>. Group total: <FILL> VND.

## 2. Place data version

`data/` from the product owners' repository (`DuyITLOR/ai-travel-planner`, commit `50d277c`, 2026-12-09)
plus `weather.json` from the lecturer's dev set (2026-12-10). SHA-256 values: `data/VERSION.md` /
`docs/DATA-VERSION.md`. `travel-eval/eval.mjs` and the data are byte-for-byte the published copies.

## 3. Agent command

```bash
npm run agent:run --workspace=api -- --data ../../data \
  --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run/replay
```

It writes `plans.jsonl`, `tool-log.jsonl` and `run-summary.json` and reads weather from `--data`.
Score it with `node travel-eval/eval.mjs --data data --requests travel-eval/dev-set/requests.jsonl --plans <out>/plans.jsonl --tools <out>/tool-log.jsonl`.

## 4. Committed run

Folder: `m7-run/dev-set-run/` (dev set, 12 requests, model `gemini-3.5-flash-lite`).
`eval.mjs` result (reported as returned): **FAIL** — 9 plans of 12 (`MISSING_PLAN` d04, d09, d11),
tool-call structure 99.0% (97/98), plans over a cap or the group total 0, p90 61.601 s, most tool calls 12.
Details: `M7_CLI_EVAL_REPORT.md`.

## 5. Recording (≤ 5 minutes)

<FILL: link> — one group plan from the request to Save on the deployment.

## 6. Notes

- Save idempotency records are held in memory (single API instance); the one-schedule-per-plan-revision
  guarantee itself is a database unique constraint on publications, so Save twice shares one schedule even after a restart.
- Model, cost per plan and free-tier arithmetic: README, section on the agent run log.
