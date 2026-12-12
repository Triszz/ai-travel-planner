# Agent tools contract (M3)

- **Contract status:** Draft for team review (PA#3, Milestone 3)
- **API version:** v1
- **Base path:** the tools are internal to the backend; they are not a public REST surface.
- **Purpose:** define the seven tools that the M3 agent may call, their arguments, their results, their authorization, and what is deterministic backend code rather than a model decision.

The structural source of truth is `travel-eval/README.md` ("Tool-call log"), which is the lecturer's published definition. This contract adds the semantic rules that the evaluator deliberately leaves to us ("This checks the structure only. Whether the place id in a call exists is for your tools to answer.").

---

## 1. Invariants

The backend MUST enforce all of the following.

1. **Identity comes from the session.** The caller is the subject of the verified access token (`AuthenticationGuard` → `request.user.userId`). No tool argument may set, override or imply it.
2. **Exactly seven tools.** `get_profile`, `search_places`, `get_menu`, `get_travel_time`, `get_weather`, `compute_cost`, `validate_plan`. No extra tool, no renamed parameter.
3. **A model-supplied id is untrusted input.** A place id, member id, group id or date from the model is validated against authoritative data before use.
4. **Active membership is checked server-side** for every group-scoped tool.
5. **Money is computed only by backend code.** No tool returns a total that a model calculated, and the model is never asked to do arithmetic that a check depends on.
6. **No names or emails reach a model.** A tool result carries member ids, not display names or email addresses.
7. **Arguments are validated before any lookup.** An invalid argument is a structured tool error, never a database query.
8. **Tools are side-effect free.** They read and compute; they never mutate a plan, a group or a cap.
9. **A tool error is data for the model**, not an HTTP failure: `{ ok: false, code, message }`, with a stable `code`. Tool error codes and validator violation codes are different vocabularies and are never mixed: a tool error uses `ToolErrorCode` (§2.1), a plan problem uses the evaluator's rule name inside `validate_plan`'s `violations`.

## 2. Common shapes

### 2.1 Result envelope

```ts
type ToolResult<T> =
  { ok: true; data: T } | { ok: false; code: ToolErrorCode; message: string };
```

`ToolErrorCode` (closed list): `INVALID_ARGUMENTS`, `NOT_AUTHORIZED`, `NOT_FOUND`, `NOT_CANDIDATE`, `NO_DATA`, `LIMIT_EXCEEDED`.

### 2.2 Member ids and aliases

A **participant alias** identifies a member inside one authenticated `PlanningRequest`. It is `me` for an individual request, or a group participant alias (`m1`, `m2`…) for a group request. The backend creates the alias→user mapping when the request starts; the model only ever sees aliases.

- An alias is never a `userId`, and a `userId` is never accepted where an alias is expected.
- Only aliases of the caller's own request resolve. Anything else is `NOT_AUTHORIZED`.
- For a group request the mapping contains only **active** members of the caller's group.
- Tool results carry aliases and ids, never a display name or an email.

### 2.3 Stop shape

`compute_cost` and `validate_plan` take `stops`, in the same format as a plan stop (`travel-eval/README.md`, _Plans_):

```ts
interface Stop {
  date: string; // YYYY-MM-DD, a requested date
  place: string; // place id, p001..p150
  start: string; // HH:MM
  end: string; // HH:MM
  items: Array<{ item: string; qty?: number; for?: string[] }>;
}
```

`qty` defaults to 1 and must be an integer ≥ 1. `for` defaults to every member and must name a participant **alias** of the request (§2.2), never a raw user id. An empty `items: []` is valid and means "nothing chosen at this stop": the rule layer answers `NO_ITEM`, the schema does not reject it (`travel-eval/eval.mjs`, `travel-eval/README.md:186`). A non-array `items`, a malformed entry, an unknown key or an invalid quantity is still `SCHEMA`.

## 3. The seven tools

### 3.1 `get_profile`

|          |                   |
| -------- | ----------------- |
| Required | `member` (string) |
| Optional | none              |

Result:

```ts
{ requestId, memberId, budgetKind: 'individual' | 'group',
  amountVnd?: number,            // individual
  groupTotalVnd?: number,        // group
  spendingCapVnd: number | null, // this member's own cap
  effectiveCapVnd: number | null,// lowest non-null cap among active members; null = no cap configured (never 0)
  interests: string[] }
```

Authorization: the caller must be an active member of the group. `member` is a participant alias of the caller's own `PlanningRequest` (§2.2): `me` for an individual request, or an active group participant alias. A raw user id or a foreign alias is `NOT_AUTHORIZED`.

### 3.2 `search_places`

|          |                                                                                        |
| -------- | -------------------------------------------------------------------------------------- |
| Required | none                                                                                   |
| Optional | `type`, `district`, `setting` (`indoor`/`outdoor`), `date`, `time`, `priceLevel` (1-4) |

Result: `{ items: PlaceSummary[], total: number }`, where `PlaceSummary` has `id`, `name`, `type`, `district`, `setting`, `priceLevel`, `ticketPriceVnd`, `open: boolean | null`.

Filters compose. `type` is checked against `PLACE_CATEGORIES`, `district` against `PLACE_DISTRICTS`, `priceLevel` against 1..4, `date` and `time` against their formats. Only candidate places are returned (see §4.2).

### 3.3 `get_menu`

|          |                  |
| -------- | ---------------- |
| Required | `place` (string) |
| Optional | none             |

Result: `{ placeId, items: Array<{ itemId, name, kind, priceVnd }> }`, every stored item of the place in ascending `itemId` order. The published data has 1-8 items per place (food, cafe, bars and malls have 3-8; attractions at least 1), so no item is hidden. `NOT_FOUND` for an unknown place, `NOT_CANDIDATE` when the place has no menu.

### 3.4 `get_travel_time`

|          |                                |
| -------- | ------------------------------ |
| Required | `from` (string), `to` (string) |
| Optional | none                           |

Result: `{ from, to, minutes: number, distanceM: number }`. Both arguments are nodes of `travel_time_matrix.json` (`place_ids`). Lookup is `minutes[indexOf(from)][indexOf(to)]`; the matrix is **asymmetric**, so the direction matters. A missing node is `NOT_FOUND`; a `null` entry is `NO_DATA`.

### 3.5 `get_weather`

|          |                       |
| -------- | --------------------- |
| Required | `date` (string)       |
| Optional | `hour` (integer 0-23) |

Result: `{ date, holiday: string | null, rain: Array<number | null> }`, or with `hour`, `{ date, hour, rainPercent, holiday }`. Dates outside the frozen forecast file are `NO_DATA`. The forecast window is 7 days from `asOf`, counting `asOf` as day 1.

A `null` element means **unknown**, not dry: it is never returned or read as 0% rain. The evaluator accepts `null` elements (`travel-eval/eval.mjs:259`) but refuses a request whose forecast window has no decidable value (`eval.mjs:308-315`), so a window without coverage is a data problem rather than a silent pass. See `docs/DECISIONS.md`, R-7.

Concretely, `validate_plan` answers `NO_DATA` when the request's own `hours` window, on a requested date inside the forecast, has an hour the weather file cannot decide (a `null` element, a missing hour, a missing date, or no weather file at all). That check follows the evaluator's: it covers the request window rather than the places a draft happens to choose, so an unknown hour can never be read as "dry" for a plan that would be reported as passing. Hours outside the requested window are not required.

### 3.6 `compute_cost`

|          |                  |
| -------- | ---------------- |
| Required | `stops` (Stop[]) |
| Optional | none             |

Result:

```ts
{ currency: 'VND', groupTotal: number,
  perMember: Array<{ memberId, amount, withinOwnCap, withinEffectiveCap }>,
  groupBudgetVnd: number | null, effectiveCapVnd: number | null,
  withinGroupBudget: boolean, passed: boolean }
```

Deterministic. It reuses the place and menu prices from the database, never a price the model supplied. It applies the cost policy of §5.

### 3.7 `validate_plan`

|          |                  |
| -------- | ---------------- |
| Required | `stops` (Stop[]) |
| Optional | none             |

Result: `{ passed: boolean, violations: Array<{ rule, stop?: number, memberId?, message }> }`, using the evaluator's rule names (`PLACE_NOT_FOUND`, `PLACE_NOT_CANDIDATE`, `ITEM_NOT_FOUND`, `NO_ITEM`, `OUTSIDE_REQUEST`, `CLOSED`, `TRAVEL_TIME`, `RAIN`, `OVER_AMOUNT`, `OVER_CAP`, `OVER_TOTAL`, `EMPTY_DAY`) plus `SCHEMA` for shape errors.

A structural problem returns `SCHEMA` **alone**: no business rule is evaluated for that input (`travel-eval/eval.mjs:418-435`). `memberId` is present on member-scoped rules (`NO_ITEM`, `OVER_CAP`, `OVER_AMOUNT`) and absent otherwise. If the request's own context lacks a field the rules need (its budget or its hours window), the tool answers `NO_DATA` rather than evaluating against an invented limit.

## 4. Data access

### 4.1 Sources

| Data                                                            | Source                                                                  | Tool                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------- |
| Places, opening hours, category, district, setting, price level | `places` table via `PlaceRepository` (imported from `data/places.json`) | `search_places`               |
| Menu items and prices                                           | `menu_items` table (`MenuItemRepository`)                               | `get_menu`, `compute_cost`    |
| Travel times                                                    | `data/travel_time_matrix.json`                                          | `get_travel_time`             |
| Weather and holidays                                            | `data/weather.json` (frozen dev-set file)                               | `get_weather`                 |
| Group, members, caps, total                                     | `groups` module (`GroupStore`)                                          | `get_profile`, `compute_cost` |

The model reaches these only through the tools. No tool exposes a repository or a Prisma client.

### 4.2 Candidate eligibility

A place is a candidate when it has valid opening hours **and** at least one valid menu item (product owners' decision 1, already implemented as `isEligiblePlace` in `places/domain/place-eligibility.ts`). A place with `openingHours === null` or an empty menu is never returned by `search_places` and is `NOT_CANDIDATE` in `validate_plan`.

### 4.3 Opening hours

Reuse `places/domain/opening-hours.ts` unchanged: opening inclusive, closing exclusive, several periods per day, and a closing time above 24:00 continuing into the next weekday. A stop must fit inside **one** period; starting exactly at opening or ending exactly at closing is allowed.

### 4.4 Rain

An outdoor stop is rejected when any hour it touches has a rain chance **above 60%** (exactly 60% is allowed). A stop ending at 13:00 does not touch the 13:00 hour. The rule applies only to dates inside the forecast window.

## 5. Cost policy

- A menu item's cost is `priceVnd × qty` (`qty` default 1), charged **in full** to each member named in `for`. The price is never divided among members.
- The group spending total is the sum of the per-member costs.
- `ticket_price_vnd` is never added on top of selected menu items (product owners' `data/README.md`); it is display and filter data only.
- This matches `travel-eval/eval.mjs` (`addCost`). See `docs/DECISIONS.md` (D1, 2026-12-11) and `M3_DESIGN.md` §5.3 for the worked example.

## 6. Deterministic versus model-facing

| Responsibility                         | Owner   |
| -------------------------------------- | ------- |
| Which places are candidates            | Backend |
| Whether a stop is inside opening hours | Backend |
| Travel time fits the gap               | Backend |
| Rain rule                              | Backend |
| Prices, totals, per-member cost        | Backend |
| Cap and budget comparisons             | Backend |
| Choosing places, order, times, items   | Model   |
| Writing the user-facing explanation    | Model   |

The model never computes a number that a check depends on.
