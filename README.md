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

The backend agent calls the Google Gemini Developer API. The key is read by the
NestJS API from **`apps/api/.env`** (the API loads it with `dotenv/config`), and
it never leaves the server.

1. Open [Google AI Studio](https://aistudio.google.com/).
2. Go to the API keys page.
3. Create a Gemini API key.
4. Copy it locally.
5. Open `apps/api/.env` (create it from `apps/api/.env.example` if missing).
6. Set `GEMINI_API_KEY` to your key.
7. Optionally set `GEMINI_MODEL` (the default is the verified Free Tier model `gemini-3.6-flash`).
8. Restart the API server.
9. Run the smoke test from `apps/api`: `npx tsx src/agent/port/gemini-smoke-test.ts`.

```dotenv
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
GEMINI_MODEL=gemini-3.6-flash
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
- Provider / model: **Google Gemini Developer API, Free Tier**, with `@google/genai`. The default model is `gemini-3.6-flash` (stable Flash, verified Free Tier on 2026-12-11 at [models](https://ai.google.dev/gemini-api/docs/models) and [pricing](https://ai.google.dev/gemini-api/docs/pricing)), overridable with `GEMINI_MODEL`. The backend adapter is `apps/api/src/agent/port/gemini-model-provider.ts`; the key lives in `apps/api/.env`.
- Free Tier limits: input and output are free of charge, rate-limited. Grounding with Google Search and Maps is **not** available on the Free Tier, and the agent does not use it.
- **Privacy:** on the Free Tier, "Used to improve our products" is **Yes** in Google's pricing table, so submitted content may be used to improve Google's products. Send only places and interests, never a name or an email (the tools never return them).
- Cost per plan: Free Tier, so $0 while the quota lasts; no token price is invented here.
- Spending cap: The Free Tier has no charge. Before any paid key is activated, set a spending cap at the provider and document the exact figure.

## Data credits

OpenStreetMap, Wikimedia, Open-Meteo.

## Documents

- `docs/contract/`: endpoint contract
- `docs/DECISIONS.md`: team decisions
- `AI-LOG.md`: AI tool usage log

## Security

- Model API keys must never reach the browser.
- Configure a spending cap for the selected model provider.
- Document the selected model and the estimated cost per plan.
