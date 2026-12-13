# `POST /api/v1/planning-runs` contract

Starts one private agent run and returns its draft. This is the **run** endpoint
only: it does not save, publish, or share anything.

## Method and route

`POST /api/v1/planning-runs` (global prefix `api/v1`, controller `planning-runs`).

## Authentication

Required: `Authorization: Bearer <access token>`. The guard verifies the token
before the body is read; a missing or invalid token is `401`.

The caller identity is `request.user.userId`, taken from the verified token
(`callerId`). The request body can never set it.

## Request

Content type `application/json`.

| Field     | Type   | Required | Rules                                          |
| --------- | ------ | -------- | ---------------------------------------------- |
| `prompt`  | string | yes      | non-empty after trim, at most 2000 characters  |
| `date`    | string | yes      | a real calendar date, `YYYY-MM-DD`             |
| `groupId` | string | no       | non-empty; the caller must be an active member |

Unknown fields are rejected (`400 UNKNOWN_FIELD`), so `userId`, `budget`, or any
other override cannot be smuggled in.

## Session-derived identity

- `userId`: always from the verified token.
- `groupId`: from the body only after the server checks that the caller is an
  active member of that group. A group that does not exist, or where the caller
  is not an active member, answers the uniform `404 GROUP_NOT_FOUND` (the same
  answer for both, so membership of a group cannot be probed).
- Omitting `groupId` runs for the caller alone.

## Success response

`201 Created`

```json
{
  "runId": "uuid",
  "status": "completed | incomplete | failed",
  "draft": { "days": [] },
  "warnings": ["..."],
  "limitReached": null,
  "toolCalls": 3,
  "repairRounds": 0,
  "validated": false
}
```

`status` is `completed` only when the business validator returned zero
violations. `incomplete` means a draft exists but has warnings (a repair or tool
limit was reached, or validation still reports violations). `validated` mirrors
`status === 'completed'` and is never true otherwise.

## Error responses

RFC 9457 problem details, `application/problem+json`.

| Status | `code`                 | When                                          |
| ------ | ---------------------- | --------------------------------------------- |
| 400    | `INVALID_REQUEST_BODY` | body is not a JSON object                     |
| 400    | `UNKNOWN_FIELD`        | an unknown body field                         |
| 400    | `INVALID_PROMPT`       | missing, empty, or over 2000 characters       |
| 400    | `INVALID_DATE`         | not a real `YYYY-MM-DD` date                  |
| 400    | `INVALID_GROUP_ID`     | `groupId` present but not a non-empty string  |
| 401    | `INVALID_ACCESS_TOKEN` | missing, malformed, or unverifiable token     |
| 404    | `GROUP_NOT_FOUND`      | unknown group, or caller not an active member |
| 502    | `AGENT_RUN_FAILED`     | the agent produced no usable draft            |

Provider failures (quota, timeout, bad key, model not found) all map to
`AGENT_RUN_FAILED`. The response never contains the provider's message, the SDK
error, a stack trace, a provider URL, or the API key. A provider failure is
never turned into a successful empty plan.

If `GEMINI_API_KEY` is missing when the endpoint is called, the run fails the
same way (`AGENT_RUN_FAILED`); it does not silently fall back to a fake model.

## Agent limits

Unchanged from the agent loop: at most **12 tool calls**, at most **2 repair
rounds**, and a **90 second** deadline per run. When a limit is reached the loop
keeps its best draft and returns `incomplete` with a warning and
`limitReached` set. It never reports a limit hit as success.

## Draft privacy guarantee

The draft is returned only in this response, to the caller who owns the token.
It is not persisted and there is no retrieval route: `GET
/api/v1/planning-runs/:runId` does not exist and answers `404`. A second group
member therefore cannot read the first member's draft. The draft never enters a
group-visible schedule and is not a saved plan.

## Synchronous, not asynchronous

The endpoint is synchronous: it waits for the run (bounded by the 90 second
deadline) and returns the draft in the same response. It is not a job API:
nothing is persisted, so there is no run to poll. An asynchronous design would
need a persisted run record and a retrieval contract, which belongs to the Save
phase.

## Limits of this phase

- Business validation at run time cannot fully pass yet, because the backend
  validator loads budget data from a persisted plan (open decision U1). A run
  therefore commonly returns `incomplete` rather than `completed`.
- No Save, no confirmations, no persistence, no frontend.
