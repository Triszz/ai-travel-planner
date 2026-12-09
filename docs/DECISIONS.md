# Decisions

## 2026-11-16

- **Stack:** Next.js, NestJS, PostgreSQL + Prisma, Python agent (from PA#3), Docker.
  - Why: Team choice.
- **AI tools:** Claude Code and Cursor; `AGENTS.md` is the single source of rules.
  - Why: Mixed team.

## 2026-11-17

- **Monorepo:** npm workspaces (`apps/api`, `apps/web`, `apps/ai-agent`).
  - Why: A single `npm ci` at the root installs all Node workspaces.

## 2026-12-05

- **Opening-hours evaluation:** A pure domain function over minutes-of-day in local Vietnam time (`Asia/Ho_Chi_Minh`), never a JavaScript `Date`.
  - Why: Search input is local time; using `Date` risks implicit UTC conversion. Opening is inclusive, closing is exclusive, and overnight periods continue into the next weekday.
- **SQL search pre-filter:** A broad superset; the domain function is the only authority for open/closed status.
  - Why: Keeps the rule in one place. The database may return extra candidates but must not drop an open place. Verified by an 11,550-assertion consistency test.
- **Prisma client generation:** Generate into `apps/api/src/generated/prisma`.
  - Why: Generated code must compile with the application; `tsconfig.build.json` sets `rootDir` to `./src`.
- **Search pagination:** Do not paginate in SQL; the service paginates after domain filters.
  - Why: A SQL-side limit could cut the page short when the domain layer rejects an ineligible or closed place. `total` is the full match count.
- **Dataset importer:** Upsert by source IDs inside a transaction and report inserted, updated, and unchanged counts.
  - Why: Re-running the importer must not duplicate records, and changed records must be updated in place.
- **Prisma client lifecycle:** Repositories receive a client source (a function), not a client instance.
  - Why: The client is created only on the first query. Eager resolution in the DI factory prevented applications importing the module from booting without `DATABASE_URL`, including tests.
- **Dataset and evaluator in the repository:** Track the shared data in `data/` and the lecturer's evaluator in `travel-eval/`, both byte for byte as published.
  - Why: PA#3 criterion 5 compares `eval.mjs` and the data in our repository with the published copies. The data is `places.json`, `menu_items.json` and `travel_time_matrix.json` from the product owners' repository (`DuyITLOR/ai-travel-planner`, `data/` at commit `50d277c`), plus `weather.json` from the lecturer's dev set (version of 2026-12-10). The earlier `atp-data-export` (3 December) is not the published version: it lacks `checked_at`, so `node travel-eval/eval.mjs --data data --check-data` rejects it. This replaces the earlier proposal not to track the data.
  - Rule: never edit, reformat or re-save these files. `format:check` and `lint` only cover `apps/`. To verify, compare with the published SHA-256 values in `data/VERSION.md`.
