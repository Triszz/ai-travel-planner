# PA#3 — AI Travel Planner

Team: 23127376 — Hồ Gia Huy, 23127503 — Trần Thanh Trí

## 1. Deployment

- **Web (URL to use): https://ai-travel-planner-wine-psi.vercel.app/**
- API: (https://ai-travel-planner-ho4t.onrender.com) (base path `/api/v1`)
- Commit deployed: tag `pa3`
- Hosting: web on Vercel (Next.js, server actions only — the browser never calls the API), API on Render
  (Docker image built from `apps/api/Dockerfile`), database on Supabase (PostgreSQL via Prisma).
- The model key (`GEMINI_API_KEY`) is an environment variable of the API service only. No `NEXT_PUBLIC_*`
  variable holds a secret (`NEXT_PUBLIC_API_URL` is only the API address).
- **Free tier note:** the API runs on Render's free plan, which sleeps after 15 minutes without traffic.
  The first request after a pause can take about one minute; open `<API URL>/api/v1` first and wait.

### Test accounts (one group of four members)

They hold no real data. The repository is public, so the caps below are deliberately small.

| Member | Email | Password | Role in group | Personal cap (VND) |
| ------ | ----- | -------- | ------------- | ------------------ |
| 1 | `pa3-owner@example.com` | `Pa3Test!2026` | owner | 200,000 |
| 2 | `pa3-member2@example.com` | `Pa3Test!2026` | member | 150,000 |
| 3 | `pa3-member3@example.com` | `Pa3Test!2026` | member | 180,000 |
| 4 | `pa3-member4@example.com` | `Pa3Test!2026` | member | 220,000 |

Group name / id: `PA3 Team Group` / `a0d2d63b-cfd5-4f0f-8f8d-fa2a84b1fe23`. Group total: 600,000 VND. Accounts are created via `/auth/register`; members 2–4 joined by invite link.

## 2. Place data version

`data/` from the product owners' repository (`DuyITLOR/ai-travel-planner`, commit `50d277c`, 2026-12-09)
plus `weather.json` from the lecturer's dev set (2026-12-10). SHA-256 values: `docs/DATA-VERSION.md`.
`travel-eval/eval.mjs` and the data are byte-for-byte the published copies. The same data is loaded into the
deployed database with `npm run import:dataset --workspace=api -- ../../data`
(150 places, 602 menu items, 1128 opening periods).

## 3. Agent command

```bash
npm run agent:run --workspace=api -- --data ../../data \
  --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run/replay
```

It writes `plans.jsonl`, `tool-log.jsonl` and `run-summary.json` and reads weather from `--data`, never from the
live forecast. Score it with
`node travel-eval/eval.mjs --data data --requests travel-eval/dev-set/requests.jsonl --plans <out>/plans.jsonl --tools <out>/tool-log.jsonl`.

## 4. Committed run

Folder: `m7-run/dev-set-run/` (dev set, 12 requests, model `gemini-3.5-flash-lite`).
`eval.mjs` result, reported as returned: **FAIL** — 9 plans of 12 (`MISSING_PLAN` d04, d09, d11),
tool-call structure 99.0% (97/98), plans over a cap or the group total 0, p90 61.601 s, most tool calls 12.
Details: `M7_CLI_EVAL_REPORT.md`.

## 5. Recording (up to 5 minutes)

https://youtu.be/8-g3y6DHZOQ — one group plan, from the request to Save, on the deployment above.

## 6. Known limitations

- Save idempotency records are held in memory (one API instance). "Save twice shares one schedule" does not depend on
  them: a database unique constraint on publications `[planId, revisionId]` enforces it, also after a restart.
- The committed eval run fails the dev-set bar (3 missing plans, p90 slightly above 60 s); PA#3 has no pass mark on it.
- The free-tier model is rate limited, so a plan can occasionally hit `AGENT_RUN_FAILED` or end with the red warning and the best draft (the full group flow succeeded in the recorded demo).
- The model is sampled: a re-run does not reproduce per-request outcomes exactly.
