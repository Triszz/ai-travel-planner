# AI Travel Planner

CSC13114 class project members: 23127376, 23127503.

## Technology Stack

- Frontend: Next.js + TypeScript
- Backend: NestJS + TypeScript
- Database: PostgreSQL
- ORM: Prisma
- AI Agent: Python
- Cache: Redis
- Infrastructure: Docker

## Requirements

- Node.js 22+, npm 10+
- Docker (used to run PostgreSQL and Redis locally)
- Python 3.12+ (only once `apps/ai-agent` has code, from PA#3)

## Repository Structure

- apps/web: Next.js frontend
- apps/api: NestJS backend
- apps/ai-agent: Python AI Agent
- docs: architecture and API contracts

## Environment Setup

```bash
git clone https://github.com/Triszz/ai-travel-planner.git
cd ai-travel-planner
# 1. Copy the templates, then fill in the real values before starting Docker
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/ai-agent/.env.example apps/ai-agent/.env # for PA#3
# 2. Install Node dependencies
npm ci
# 3. Start PostgreSQL and Redis (requires .env to be filled in first)
docker compose up -d
```

> **If `typecheck` fails on a fresh clone**, run `npm run prisma:generate --workspace=api` once to generate the Prisma client, then retry.

## Development Servers

Start the frontend (from the repository root):

```bash
npm run dev --workspace=web
```

Start the backend (from the repository root, in a separate terminal):

```bash
npm run start:dev --workspace=api
```

## Python Agent

The Python Agent is planned for PA#3.
Its implementation and dependency setup are not available in PA#2.

## CLI agent run (M7)

One command runs the real agent over a data folder and a requests file, offline for the data and
weather, and writes the artifacts the official evaluator reads:

```bash
npm run agent:run --workspace=api -- --data ../../data \
  --requests ../../travel-eval/dev-set/requests.jsonl --out ../../m7-run
```

| Flag | Required | Meaning |
|---|---|---|
| `--data <dir>` | yes | `places.json`, `menu_items.json`, `travel_time_matrix.json`, `weather.json` |
| `--requests <file>` | yes | one JSON request per line |
| `--out <dir>` | yes | receives `plans.jsonl`, `tool-log.jsonl`, `run-summary.json` |
| `--limit <n>` | no | only the first n requests |

Weather and every place, price and travel time come from `--data`; no live service is called.
Exit codes: `0` at least one plan, `1` no plan at all, `2` missing model configuration.

Score the artifacts with the unchanged evaluator:

```bash
node travel-eval/eval.mjs --data data --requests travel-eval/dev-set/requests.jsonl \
  --plans m7-run/dev-set-run/plans.jsonl --tools m7-run/dev-set-run/tool-log.jsonl
```

The M7 report, the committed run and its eval output are in `M7_CLI_EVAL_REPORT.md` and
`m7-run/dev-set-run/`.

## Quality Checks

These are the checks CI runs, from the repo root:

```bash
npm run lint
npm run format:check
npm run typecheck
npm test        # runs API unit tests and E2E tests
```

## Environment variables

Four env files, all git-ignored; commit only the `.example` templates:

- `.env` — root (Docker Compose variables: `POSTGRES_*`, `REDIS_*`)
- `apps/api/.env` — NestJS + Prisma (`DATABASE_URL`, `JWT_PUBLIC_KEY`, `JWT_ISSUER`, `JWT_AUDIENCE`, `PORT`, `GEMINI_API_KEY`, …)
- `apps/web/.env` — Next.js (`NEXT_PUBLIC_*` only; no secrets)
- `apps/ai-agent/.env` — Python agent (`AI_PROVIDER_*`, `BACKEND_INTERNAL_URL`, …) when the Python agent is used

Real values live only in the `.env` files (git-ignored). Only `NEXT_PUBLIC_*` values may reach the browser, and they must not be secrets.

### Gemini API key setup (agent model)

Model host: `generativelanguage.googleapis.com`. We use the free tier, so HTTP 429 can occur.

The backend agent calls the Google Gemini Developer API. The key is read by the
NestJS API from **`apps/api/.env`** (the API loads it with `dotenv/config`), and
it never leaves the server.

1. Open [Google AI Studio](https://aistudio.google.com/).
2. Go to the API keys page.
3. Create a Gemini API key.
4. Copy it locally.
5. Open `apps/api/.env` (create it from `apps/api/.env.example` if missing).
6. Set `GEMINI_API_KEY` to your key.
7. Optionally set `GEMINI_MODEL` (the default is the Free Tier model `gemini-3.5-flash-lite`).
8. Restart the API server.
9. Run the smoke test from `apps/api`: `npx tsx src/agent/port/gemini-smoke-test.ts`.

```dotenv
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
GEMINI_MODEL=gemini-3.5-flash-lite
```

`YOUR_GEMINI_API_KEY` is a placeholder: replace it locally with your real key.
Never paste the key into a chat, a terminal you will screenshot, GitHub, or any
project report. If the key is missing, the API reports that `GEMINI_API_KEY` is
not set and never prints a value.

## AI assistants

Rules for coding assistants are in `AGENTS.md` (Claude Code reads it through `CLAUDE.md`).
Permissions are written there in three tiers: allowed, ask first, never.

## Model and cost

- PA#2 status: No model provider or API key is configured. No model calls are made.
- Agent run endpoint: `POST /api/v1/planning-runs` (authenticated) starts one private agent run and returns its draft. See `docs/contract/POST-planning-runs-contract.md`. It is synchronous and persists nothing: there is no Save, no sharing, and no retrieval route in this phase.
- Provider / model: **Google Gemini Developer API, Free Tier**, with `@google/genai`. The default model is `gemini-3.5-flash-lite` (stable Flash-Lite, Free Tier verified on 2026-12-13 at [models](https://ai.google.dev/gemini-api/docs/models) and [pricing](https://ai.google.dev/gemini-api/docs/pricing)), overridable with `GEMINI_MODEL`. It is chosen for this agent because the loop calls the model many times and the hard rules (money, plan rules, argument checks) are backend code, so latency and quota matter more than model size; larger `gemini-3.6-flash` / `gemini-3.8-flash` also work, but measured ~24 s per call and intermittently answered 503/504. The backend adapter is `apps/api/src/agent/port/gemini-model-provider.ts`; the key lives in `apps/api/.env`.
- Free Tier limits: input and output are free of charge, rate-limited. Grounding with Google Search and Maps is **not** available on the Free Tier, and the agent does not use it.
- Free Tier quota (checked 2026-12-13 at [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits), where Google notes that limits are not guaranteed and are shown per account in AI Studio): for `gemini-3.5-flash-lite`, **10 requests per minute, 250K input tokens per minute, 500 requests per day**, counted per project (not per key). The larger Flash models are limited to 5 RPM and 20 RPD.
- **Privacy:** on the Free Tier, "Used to improve our products" is **Yes** in Google's pricing table, so submitted content may be used to improve Google's products. Send only places and interests, never a name or an email (the tools never return them).
- Cost per plan, with the arithmetic: a plan run is at most **1 + 2 = 3 model requests** (one generation plus at most 2 repair rounds, `AGENT_LIMITS`), and each request is bounded by the 12-tool-call budget and the 90-second deadline. One request carries the system prompt, the tool declarations of the seven tools, the conversation so far and at most 12 tool results, all far below 250K tokens. Google's pricing table lists `gemini-3.5-flash-lite` on the Free Tier as **Free of charge** (its paid price is $0.30 per 1M input tokens and $2.50 per 1M output tokens), so `cost per plan = 3 requests × $0 = $0`. The quota, not money, is the limit: at 500 requests per day, `500 ÷ 3 = 166` full plans per day (a plan that needs no repair uses 1 request, so up to 500).
- **Production model:** `gemini-3.5-flash-lite` (`gemini:gemini-3.5-flash-lite` in telemetry), provider Google Gemini Developer API, adapter `apps/api/src/agent/port/gemini-model-provider.ts`.
- **Pricing table** (`apps/api/src/observability/pricing.ts`, version `2026-12-13.1`): $0.30 per 1M input tokens and $2.50 per 1M output tokens, verified 2026-12-13 at <https://ai.google.dev/gemini-api/docs/pricing>. Money is integer micro-USD (1 USD = 1,000,000), never a float. A model the table does not list has **no** price: its cost is reported unavailable, never guessed as zero.
- **Measured cost of one plan:** the run summary of the CLI (`apps/api/src/cli/agent-run.cli.ts`) records per request the tokens and the cost in micro-USD, e.g. `usage: [{ requestId, promptTokens, completionTokens, costMicros, pricedCalls, unpricedCalls }]`. **Measured on 2026-12-23** with a real provider run (`gemini-3.5-flash-lite`, request `d01` from `travel-eval/dev-set/requests.jsonl`, run id `56b9d0b9-eb1c-4ca1-8128-85af4c520893`): **13 841 input tokens, 444 output tokens, 14 285 total, 6 model calls, 5 262 micro-USD = $0.005262 per plan** (about half a cent). The same figure was read back from all four representations: the provider usage in `run-summary.json`, the run trace, the metrics/dashboard read model and the price table (13 841 × $0.30/1M + 444 × $2.50/1M = 4 152.3 + 1 110 = 5 262.3 → 5 262 micro-USD, pricing version `2026-12-13.1`). Three runs of the same request gave 9 655, 10 692 and 5 262 micro-USD: a plan costs a few thousand micro-USD, and the spread comes from how many tool calls and repair the model chose, so the figure quoted is one measured run, not a bound. The cap in effect for these runs was the default $5.00, so utilization after the measured run is 0.105%.
- **Spending cap:** `MODEL_SPEND_CAP_USD`, default **$5.00** (`DEFAULT_CAP_USD` in `apps/api/src/observability/spend-cap.ts`). It is enforced, not displayed: each model call reserves a pessimistic estimate against an in-process ledger before it is dispatched, and a refused reservation ends the run with `SPEND_CAP` and makes no call. The reservation is settled with the provider's real usage afterwards, so the next call sees the truth even when the estimate was low. `MODEL_SPEND_CAP_UNKNOWN_COST=allow` lets a call whose model has no price proceed (the default is `refuse`). The dashboard shows spend, cap, remaining budget and utilization at `/observability`, and the API exposes the same snapshot as `spend` on `GET /observability/metrics`.
- Run log (M4): every run appends one JSON line to `AGENT_RUN_LOG_PATH` (default `apps/api/logs/agent-runs.jsonl`). It holds the run id, the request id, the user and group ids, the model, the outcome, the limit reached, the tool names called with an ok flag, the repair rounds and the duration. It never holds the prompt, the model output, a tool result, a name, an email or a token.

## Data credits

OpenStreetMap, Wikimedia, Open-Meteo.

## Documents

- `docs/contract/`: endpoint contract
- `docs/DECISIONS.md`: team decisions
- `AI-LOG.md`: AI tool usage log

## Security

- Model API keys must never reach the browser.
- The model provider's spending cap is configured in the deployment (`MODEL_SPEND_CAP_USD`, default $5) and enforced by the backend before each model call, not only warned about on the dashboard.
- The selected model and the measured cost per plan are documented above and in `AI-LOG.md`.
