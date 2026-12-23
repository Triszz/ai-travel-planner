# Draft sharing, read and edit (M5-B Option B)

- **Contract status:** Approved design (Product Owner decision, 2026-12-21)
- **API version:** v1
- **Base path:** `/api/v1`
- **Purpose:** Let a plan owner explicitly grant selected active group members read/edit access to one private draft, revoke that access, and let two authenticated accounts edit the same revision without silent loss. This contract covers GET/PATCH draft access and editor grants. Save/publish remains governed by `POST-plans-planId-save-contract.md` and stays owner-only.

## 1. Invariants

1. Caller identity comes only from the verified bearer token. `ownerId`, `memberId`, `groupId`, `role` or editor-grant values in a request body are never proof of identity or permission.
2. A plan has exactly one owner. The owner retains read/edit access independently of grants.
3. A grant is scoped to exactly one plan and one user. No group-wide or cross-plan sharing is implied.
4. Drafts are private by default. A non-owner may read or edit a draft only when an active grant for that plan and current active membership in the plan's group both exist.
5. Only the plan owner may grant or revoke editors, and only for their own plan. A shared editor cannot grant or revoke access, change ownership, Save/publish, change confirmation state or bypass validation.
6. A grant target must be an active member of the plan's group when the grant is created. A grant never makes an outsider a group member.
7. If the recipient leaves the group, the stale grant no longer authorizes access. Revocation takes effect on the next server request; client state is never authoritative.
8. Unauthorized drafts are indistinguishable from absent drafts: absent plan, unshared draft, revoked grant, wrong plan, wrong group and inactive membership all return the uniform `404 plan-not-found`. Grant endpoints do not reveal another owner's plan.
9. PATCH requires exactly one strong `If-Match` ETag. A stale ETag returns `412 plan-revision-conflict` with the current ETag; it never silently replaces another editor's change.
10. Revision appends remain atomic: the server rechecks the base revision under a transaction and row lock, and exactly one of two stale-base edits wins.
11. Errors are RFC 9457 `application/problem+json` from the global filter, with a stable `urn:ai-travel-planner:problems:<type>` type.

## 2. Authentication and shared model

All endpoints require `Authorization: Bearer <access-token>`. Invalid or missing tokens return `401 unauthenticated` with `WWW-Authenticate: Bearer`.

### 2.1 Shared read/edit rule

The same rule authorizes `GET /plans/{planId}` and `PATCH /plans/{planId}`:

```text
allowed = plan.ownerId == caller.userId
       OR (plan.groupId != null
           AND active grant(planId, caller.userId)
           AND active GroupMember(plan.groupId, caller.userId))
```

The plan and its current revision must exist. A non-owner with an inactive grant record, no grant, inactive membership or membership in another group is refused. Ownership alone is enough to read/edit a draft; Save always applies its stricter owner-and-active-member rule separately.

### 2.2 Grant representation

An editor grant contains:

| Field | Meaning |
|---|---|
| `planId` | The one draft whose access is shared. |
| `userId` | The granted member's id. |
| `createdAt` | Server time when the owner granted access. |

A grant is removed on revoke. Membership status is read from current persisted group data, not copied into the grant. Grant listing never exposes email addresses, passwords or model prompts.

## 3. Endpoints

### 3.1 GET /plans/{planId}

Returns the draft and its strong ETag when the shared read/edit rule allows it. `ETag` is set to the same quoted revision id carried in the body. The draft view includes `access: "owner" | "editor"`, derived from the verified session; it tells the web UI whether to offer Save and grant administration, and is never accepted as a client-supplied role. Otherwise `404 plan-not-found`, identical to an unknown plan.

### 3.2 PATCH /plans/{planId}

Body: `{ "schedule": <Schedule> }`. Unknown fields, including identity fields, are `400 unknown-field`. `If-Match` is mandatory: missing → `428 precondition-required`; malformed, weak, wildcard or multiple values → `400 invalid-if-match`. A valid but stale ETag → `412 plan-revision-conflict` with the current `ETag`. A successful PATCH appends one immutable revision, advances the ETag, and sets `ETag` in the response. Authorization is checked before the ETag comparison, so a revoked caller cannot learn revision state from a conflict response.

### 3.3 GET /plans/{planId}/editors

Owner-only. Returns the current grants of this plan:

```json
{
  "planId": "…",
  "editors": [
    { "userId": "…", "displayName": "…", "status": "active", "createdAt": "…" }
  ]
}
```

`displayName` is included only for the owner, who is already entitled to see group members in the group screen. `status` reflects current group membership; a stale grant for a member who left is marked `inactive` here but does not authorize access. An absent plan or a non-owner caller gets `404 plan-not-found`.

### 3.4 POST /plans/{planId}/editors

Owner-only. Body: `{ "userId": "<UUID>" }`. Unknown fields are rejected. The target must be an active member of the plan's group; the owner cannot grant to themselves and cannot grant using a body-supplied actor/owner/group value.

- `201 Created` with the created grant representation and `Location: /api/v1/plans/{planId}/editors/{userId}` on first grant.
- `200 OK` with the existing grant representation when the same active grant already exists (idempotent replay).
- `400 invalid-request-body` / `400 unknown-field` for malformed bodies; a non-UUID target is `400 invalid-editor-id`.
- `404 plan-not-found` for an absent plan, a non-owner caller, an inactive owner, a missing group, a target who is not an active group member, or a target who is the owner. The same answer is used so grant attempts cannot enumerate plans or members.
- `409 plan-state-conflict` when the plan is archived or deleted.

### 3.5 DELETE /plans/{planId}/editors/{userId}

Owner-only. Removes the grant for that specific plan and user.

- `204 No Content` when the grant was removed.
- `204 No Content` when no grant exists, so repeated revocation is idempotent and does not disclose whether a grant existed.
- `400 invalid-editor-id` for a malformed user id.
- `404 plan-not-found` for an absent plan or a non-owner caller; the same answer is used for a user outside the plan's group, so revocation cannot enumerate members.
- `409 plan-state-conflict` when the plan is archived or deleted.

Revocation deletes the grant row. It does not rewrite revision history, change ownership, unpublish a schedule or invalidate already committed revisions. The next GET/PATCH by the revoked member is refused. If access is later re-granted, an old ETag is still stale and receives `412`; the client must reload before retrying.

## 4. Concurrency and consistency

1. PATCH always uses the existing `appendRevisionIfCurrent` transaction, `SELECT … FOR UPDATE`, base-revision recheck, insert and conditional pointer update. Sharing adds an authorization check before this path; it does not replace it.
2. Two authorized identities holding the same ETag may both reach PATCH. At most one succeeds with `200`; the other gets `412 plan-revision-conflict` naming the current ETag. The loser writes no revision, and the winner's change survives. The client reloads the latest revision and creates a new PATCH; no automatic merge is performed.
3. Authorization is read on each request. A request that passes a grant check but loses to a concurrent revoke may create one revision if its PATCH commits before the revoke; after the revoke commits, subsequent requests are refused. The grant check is not cached in the web client. If stricter serialization is needed later, it must be a separate contract change.
4. Save rechecks owner, active membership and revision identity before publication and at commit time. Shared editors cannot Save at any point.

## 5. Errors

| Status | Type | Use |
|---|---|---|
| `400` | `invalid-request-body` / `unknown-field` / `invalid-editor-id` | Malformed editor body or target id. |
| `400` | `invalid-if-match` | Weak, wildcard, multiple or malformed PATCH/Save precondition. |
| `401` | `unauthenticated` | Missing, invalid or expired token. |
| `404` | `plan-not-found` | Unknown, unshared, revoked, foreign-plan, cross-group or non-owner access; also an ineligible grant/revoke target. |
| `409` | `plan-state-conflict` | Grant/revoke on an archived or deleted plan. |
| `412` | `plan-revision-conflict` | Valid but stale `If-Match`; current ETag included in the response header. |
| `428` | `precondition-required` | Missing mandatory `If-Match`. |

No `403` is used for another user's draft or grant; uniform `404` preserves M5-B privacy.

## 6. Contract tests

Tests must prove: owner read/edit without a grant; granted active member read/edit; non-shared, outside-group, revoked and former-member refusal; forged identity fields have no effect; owner-only grant/revoke; idempotent grant/revoke; two authenticated identities editing one revision with exactly one winner and one `412`; reload-and-retry; grant isolation across plans and groups; Save refuses shared editors; and existing owner Save confirmation, validation and publication behavior is unchanged. In-memory tests are not a substitute for PostgreSQL row-lock evidence.
