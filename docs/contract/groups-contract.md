# Auth, groups, invites and member caps

- **Contract status:** Draft for team review (PA#3, Milestone 2)
- **API version:** v1
- **Base path:** `/api/v1`
- **Purpose:** Let users sign in, form a group with a group total, invite members by link, and let each member set their own spending cap.

---

## 1. Invariants

1. Caller identity always comes from the verified access token. It MUST NOT be read from a body, query or path value as proof of identity.
2. A spending cap can only be changed by the member it belongs to. The group owner has no override.
3. A user who is not an **active** member of a group learns nothing about it: every group-scoped read or write returns the same `404 group-not-found`. This includes a member whose `status` is `inactive`, and it includes an inactive owner: owner-only actions also require the owner to be an active member, so an inactive owner gets `404`, not `403`. The API cannot make an owner inactive (the owner cannot leave, section 3.4), so this state only comes from data changed outside the API or from a future feature; it is specified so the rules stay safe if it ever appears.
4. Money is an integer number of VND, never a floating point value. `totalBudgetVnd` is from 1 to 1_000_000_000 (1 billion VND). `spendingCapVnd` is from 0 to 1_000_000_000. Both bounds are inclusive.
5. The effective cap used by the validator is the lowest non-null `spendingCapVnd` among the active members of the group. A member with `null` has set no cap.
6. A group invite token is shown once. Only its hash is stored.
7. No endpoint here sends a user name or email address to a model.
8. A `groupId` or `inviteId` that is not a well-formed UUID returns the same `404` as one that does not exist (`group-not-found` or `invite-not-found`), never a `400` and never a database error.
9. Errors are RFC 9457 `application/problem+json`, with `type` = `urn:ai-travel-planner:problems:<type>`, from the global exception filter.

## 2. Authentication

All endpoints except `POST /auth/register` and `POST /auth/login` require `Authorization: Bearer <access-token>`. A missing, expired or invalid token returns `401 unauthenticated`.

Access tokens are RS256 JWTs with `sub` = user id. They carry no other claim than `iss`, `aud`, `iat`, `exp` and `sub` (no email, no name). They are valid for 12 hours (`expiresIn` = 43200 seconds). The signing key exists only in the backend.

A token is invalid, and the response is `401 unauthenticated` with header `WWW-Authenticate: Bearer`, when it is: missing; not a `Bearer` scheme; not a well-formed JWT; signed with another key; signed with another algorithm (including `none` and `HS256`); expired; issued by another issuer; or issued for another audience. The response is the same in every case and does not say which check failed. A rejected request has no side effect: no group, invite or member is created or changed.

`POST /auth/register` and `POST /auth/login` ignore the `Authorization` header.

### 2.1 POST /auth/register

| Field         | Rules                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`       | valid email, at most 254 characters; trimmed and lower-cased before use, so two addresses that differ only in case or surrounding spaces are the same account |
| `password`    | 8 to 128 characters                                                                                                                                           |
| `displayName` | 1 to 50 characters                                                                                                                                            |

- `201` `{ user: { id, displayName }, accessToken, expiresIn }`. `expiresIn` is in seconds. The response never contains the email, the password or its hash. Unknown body fields (such as `id` or `role`) are ignored; the server always chooses the user id.
- `400 invalid-request-body`
- `409 email-taken`

The password is stored as a scrypt hash with a per-user salt. It is never logged or returned.

### 2.2 POST /auth/login

Body: `{ email, password }`.

- `200` `{ accessToken, expiresIn }`. The email is trimmed and lower-cased as in 2.1. A password longer than 128 characters is `400`; there is no minimum length on login.
- `400 invalid-request-body`
- `401 invalid-credentials`: the same response for an unknown email and for a wrong password.

## 3. Groups

### 3.1 POST /groups

Body: `{ name, totalBudgetVnd }`. `name` is 1 to 80 characters, `totalBudgetVnd` is an integer from 1 to 1_000_000_000.

- `201` the group. The caller becomes its owner and an active member with `spendingCapVnd: null`.
- `400 invalid-request-body`

### 3.2 GET /groups/{groupId}

Members only.

- `200` `{ id, name, totalBudgetVnd, ownerId, members: [{ userId, displayName, role, status, spendingCapVnd }] }`
- `404 group-not-found` (also for a caller who is not an active member)

`role` is `owner` or `member`. `status` is `active` or `inactive`.

### 3.3 PATCH /groups/{groupId}

Owner only. Body: `{ totalBudgetVnd }` (integer from 1 to 1_000_000_000).

- `200` the group
- `400 invalid-request-body`
- `403 owner-only`: the caller is an active member but not the owner.
- `404 group-not-found`

Order of checks: authentication (`401`), then group membership (`404`), then owner (`403`), then the body (`400`).

### 3.4 POST /groups/{groupId}/leave

Any active member **except the owner**. No body.

- `204`: the caller's `status` becomes `inactive`. Their `role` and `spendingCapVnd` are kept.
- `400 invalid-request-body`: the request has a non-empty body.
- `404 group-not-found`: the caller is not an active member. This includes a caller who already left, so repeating the request returns `404`, not `204`.
- `409 owner-must-transfer`: the caller is the owner of the group. The owner can never leave, even when the owner is the only member. The group is unchanged and the owner keeps every owner right. Transferring ownership is not part of this version; until it exists, an owner has no way to leave.

Order of checks: authentication (`401`), then group membership (`404`), then body (`400`), then owner (`409`).

Effects of a member leaving:

- The caller stops being an active member: from now on every group-scoped request by the caller returns `404 group-not-found` (invariant 3).
- The remaining active members still see the caller in `GET /groups/{groupId}` with `status: "inactive"`.
- An inactive member's cap is **not** part of the effective cap (invariant 5), and the member is not counted in the spending checks of the validator.
- Nothing is deleted. The member can come back by accepting a valid invite (4.3) and then has the same role and cap as before.

Because the owner cannot leave, a group always keeps an active owner who can create invites and change the total. In this version no API call can leave a group without an active owner.

## 4. Invites

### 4.1 POST /groups/{groupId}/invites

Owner only. No body.

An invite is a **multi-use link**: any number of different users can accept the same invite until it expires or the owner revokes it. There is no use limit. Revoking an invite stops further accepts; it does not remove members who already joined.

**Revocation is final for later accepts, also under concurrency.** Once `DELETE /groups/{groupId}/invites/{inviteId}` has answered `204`, no accept of that token can create or reactivate a membership. An accept that is still in flight when the revocation commits is answered `404 invite-not-found`. An accept that has already passed the point where it reserves the invite may still succeed, and the revocation then does not undo the membership it created. Accepting and revoking therefore see each other in one order, never in both.

- `201` `{ inviteId, token, expiresAt }`. `token` is 32 random bytes, URL-safe, returned only in this response. An invite expires 7 days after creation.
- `400 invalid-request-body`: the request has a non-empty body.
- `403 owner-only`
- `404 group-not-found`

Order of checks: authentication (`401`), then group membership (`404`), then owner (`403`), then body (`400`).

### 4.2 DELETE /groups/{groupId}/invites/{inviteId}

Owner only. Revokes the invite.

- `204`. Revoking an invite that is already revoked is also `204` and changes nothing.
- `403 owner-only`
- `404 group-not-found`, or `404 invite-not-found` when the invite does not belong to the group, does not exist, or its id is not a well-formed UUID.

Order of checks: authentication (`401`), then group membership (`404`), then owner (`403`), then the invite (`404`).

### 4.3 POST /invites/{token}/accept

Any authenticated user. No body. The same token can be accepted by many different users (see 4.1).

- `200` `{ groupId, member }`
- A user who is already an active member gets `200` and no duplicate member is created.
- A member who was `inactive` becomes `active` again and keeps their `role` and their `spendingCapVnd`. This applies to an inactive owner too: accepting a valid invite makes them an active owner again.
- `400 invalid-request-body`: the request has a non-empty body.
- `404 invite-not-found`: an unknown, expired, revoked or malformed token. The cases are indistinguishable.

An invite is valid while it is not revoked and the current time is **before** `expiresAt`; from the moment `expiresAt` is reached it is expired. A token is 43 URL-safe characters; any other shape is `404` without a lookup.

Order of checks: authentication (`401`), then the invite (`404`), then the body (`400`).

## 5. Member cap

### 5.1 PATCH /groups/{groupId}/members/{userId}/cap

Body: `{ spendingCapVnd }`: an integer from 0 to 1_000_000_000, or `null` to clear the cap.

The `{userId}` MUST equal the caller's id.

- `200` the member
- `400 invalid-request-body`
- `403 cap-forbidden`: `{userId}` is not the caller. This holds even when the caller is the group owner.
- `404 group-not-found`: the caller is not an active member of the group.

Order of checks: authentication, then group membership (`404`), then `{userId}` equals caller (`403`), then body validation (`400`).

## 6. Test matrix (to be implemented test-first)

| ID       | Case                                                                     | Expected                                                                |
| -------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| AUTH-01  | register with valid body                                                 | 201, token verifies                                                     |
| AUTH-02  | register with an email already used                                      | 409 email-taken                                                         |
| AUTH-03  | login with a wrong password                                              | 401 invalid-credentials                                                 |
| AUTH-04  | login with an unknown email                                              | 401, same body as AUTH-03                                               |
| AUTH-05  | register again with the same email in another case, or with spaces       | 409 email-taken                                                         |
| AUTH-06  | register with extra fields `id` and `role`                               | 201, id chosen by the server                                            |
| GRP-01   | create a group                                                           | 201, caller is owner                                                    |
| GRP-02   | non-member reads a group                                                 | 404 group-not-found                                                     |
| GRP-03   | member (not owner) patches the group total                               | 403 owner-only                                                          |
| GRP-04   | create with total 0, negative, decimal, a string or 1_000_000_001        | 400                                                                     |
| GRP-05   | create with total 1_000_000_000 (the limit)                              | 201                                                                     |
| GRP-06   | owner patches the total to 1_000_000_001                                 | 400                                                                     |
| GRP-07   | owner patches the total to 1_000_000_000                                 | 200                                                                     |
| GRP-09   | owner changes the total; a member reads it; name and owner are unchanged | 200                                                                     |
| GRP-10   | patch with an invalid body as stranger / member / owner                  | 404 / 403 / 400 (in that order)                                         |
| GRP-11   | GET, PATCH or leave with a malformed `groupId`                           | 404 group-not-found                                                     |
| INV-01   | owner creates an invite                                                  | 201, token returned                                                     |
| INV-02   | member (not owner) creates an invite                                     | 403 owner-only                                                          |
| INV-03   | accept a valid invite                                                    | 200, member is active                                                   |
| INV-04   | accept the same invite twice                                             | 200, one member only                                                    |
| INV-05   | accept an expired invite                                                 | 404 invite-not-found                                                    |
| INV-06   | accept a revoked invite                                                  | 404 invite-not-found                                                    |
| INV-07   | two different users accept the same invite                               | 200 for both, both active                                               |
| INV-08   | owner revokes after one user joined                                      | later accept 404; the earlier member stays active                       |
| INV-09   | inactive member accepts a valid invite                                   | 200, active again, same role and cap                                    |
| INV-10   | stranger creates an invite                                               | 404 group-not-found                                                     |
| INV-11   | owner creates an invite with a body                                      | 400 invalid-request-body                                                |
| INV-12   | create with a malformed `groupId`                                        | 404 group-not-found                                                     |
| INV-13   | an active member accepts                                                 | 200, role and cap unchanged                                             |
| INV-14   | unknown / expired / revoked / malformed token                            | 404 invite-not-found, same body                                         |
| INV-15   | accept with a body                                                       | 400, nobody added                                                       |
| INV-16   | accepting never gives the owner role                                     | joiner is `member`                                                      |
| INV-17   | revoke twice                                                             | 204 both times                                                          |
| INV-21   | an accept in flight while the owner revokes (PostgreSQL)                 | revoke 204; accept 404 invite-not-found; no membership created          |
| INV-18   | member (not owner) revokes                                               | 403 owner-only                                                          |
| INV-19   | stranger revokes                                                         | 404 group-not-found                                                     |
| INV-20   | revoke an invite of another group / unknown / malformed id               | 404 invite-not-found                                                    |
| CAP-01   | member sets their own cap                                                | 200                                                                     |
| CAP-02   | member sets another member's cap                                         | 403 cap-forbidden                                                       |
| CAP-03   | owner sets another member's cap                                          | 403 cap-forbidden                                                       |
| CAP-04   | non-member sets any cap                                                  | 404 group-not-found                                                     |
| CAP-05   | cap is negative, decimal or above the limit                              | 400                                                                     |
| CAP-06   | member clears their cap with `null`                                      | 200, cap is null                                                        |
| CAP-07   | inactive member sets their own cap                                       | 404 group-not-found                                                     |
| INACT-01 | inactive member reads the group                                          | 404 group-not-found                                                     |
| INACT-02 | inactive member creates an invite                                        | 404 group-not-found                                                     |
| INACT-03 | inactive owner reads the group                                           | 404 group-not-found                                                     |
| INACT-04 | inactive owner patches the total                                         | 404 group-not-found (not 403)                                           |
| INACT-05 | inactive owner creates or revokes an invite                              | 404 group-not-found                                                     |
| INACT-06 | inactive owner sets their own cap                                        | 404 group-not-found                                                     |
| INACT-07 | inactive owner accepts a valid invite                                    | 200, active owner again                                                 |
| INACT-08 | inactive owner leaves                                                    | 404 group-not-found                                                     |
| LEAVE-01 | member leaves                                                            | 204, member's own GET now 404                                           |
| LEAVE-02 | owner leaves                                                             | 409 owner-must-transfer, owner still active and still owner             |
| LEAVE-03 | non-member calls leave                                                   | 404 group-not-found                                                     |
| LEAVE-04 | leave twice                                                              | first 204, second 404                                                   |
| LEAVE-05 | after a member leaves, another member reads the group                    | 200, member listed as `inactive` with the cap kept                      |
| LEAVE-06 | member with the lowest cap leaves                                        | effective cap becomes the lowest cap among the remaining active members |
| LEAVE-07 | member leaves, then accepts a valid invite                               | 200, `active`, same role and cap                                        |
| LEAVE-08 | owner is the only member and leaves                                      | 409 owner-must-transfer                                                 |
| LEAVE-09 | owner leaves (409), then creates an invite and patches the total         | both 201 / 200: owner rights are intact                                 |
| LEAVE-10 | leave with a non-empty body                                              | 400 invalid-request-body                                                |
| LEAVE-11 | leave with a malformed `groupId`                                         | 404 group-not-found                                                     |
| LEAVE-12 | owner leaves with a non-empty body                                       | 400 invalid-request-body (body is checked before the owner rule)        |
| LEAVE-13 | stranger leaves with a non-empty body                                    | 404 group-not-found (membership is checked first)                       |
| JWT-01   | no Authorization header, on every protected endpoint (including leave)   | 401, WWW-Authenticate: Bearer                                           |
| JWT-02   | `Basic` scheme, or `Bearer` with no token                                | 401                                                                     |
| JWT-03   | a string that is not a JWT                                               | 401                                                                     |
| JWT-04   | valid JWT signed with another RSA key                                    | 401                                                                     |
| JWT-05   | token with `alg: none`, or HS256 using the public key as secret          | 401                                                                     |
| JWT-06   | expired token                                                            | 401                                                                     |
| JWT-07   | wrong issuer, or wrong audience                                          | 401                                                                     |
| JWT-08   | invalid token on POST /groups                                            | 401 and no group created                                                |
| JWT-09   | invalid token on POST /invites/{token}/accept                            | 401 and no member created                                               |
| JWT-10   | invalid token on register / login                                        | ignored, the request is handled normally                                |
| JWT-11   | every invalid token kind, on one endpoint                                | the same response body (no hint which check failed)                     |
