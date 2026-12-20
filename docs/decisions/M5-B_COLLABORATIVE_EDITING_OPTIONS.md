# M5-B: collaborative editing options

Status: **open for decision.** No authorization code is changed by this memo.

## The question

The PA#5 rubric asks that **two accounts edit the same schedule at once, and neither loses
the other's change without warning**. Today that cannot be performed:

- `docs/DECISIONS.md` M5-B says a pre-Save draft is private to its owner. Only the owner can
  read or edit it; every other caller, group member or not, gets the uniform
  `404 PLAN_NOT_FOUND`.
- `apps/api/src/plans/plan-draft.service.ts` enforces it in `requireOwnedPlan`
  (`plan.ownerId !== userId` → `planNotFound()`), used by both `get` and `update`. Save
  (`plans.controller.ts`) checks ownership again before publishing.

What already works is the part that prevents _silent_ loss. Since `8e2d0aa`, an edit is
`appendRevisionIfCurrent`: one transaction locks the plan row (`SELECT ... FOR UPDATE`),
re-checks the pointer, inserts the revision and moves the pointer. A stale `If-Match` gets
`412 PLAN_REVISION_CONFLICT` naming the current ETag, and the web client re-reads and
reports the conflict instead of overwriting. So the mechanism is sound; what is missing is
that a **second account is allowed to edit at all**.

## Options

### A. Keep owner-private drafts (no change)

- **What changes:** nothing.
- **Rubric:** the two-account scenario stays impossible. The anti-overwrite guarantee is
  demonstrated only by one account editing against itself (a stale ETag).
- **Privacy:** strongest. A draft never leaves its owner.
- **Cost:** lowest.
- **Risk:** the rubric item reads as unmet, however good the conflict handling is.

### B. Explicitly shared drafts (opt-in per plan)

- **What changes:** the owner can share a draft with its group; a shared draft may be read
  and edited by the group's active members. Unshared drafts stay private as in A.
- **Rubric:** fully met, and demonstrable with two real accounts.
- **Privacy:** the owner decides per plan, so M5-B's intent ("not by obscurity") survives as
  a default rather than an absolute.
- **Cost:** medium: a share flag (or a membership-derived rule), an authorization branch in
  `requireOwnedPlan`-style checks, and a two-account test.
- **Risk:** every edit path must be re-checked against the new rule; the owner must still be
  distinguishable for Save, which publishes.

### C. Group-member draft access (no opt-in)

- **What changes:** any active member of the plan's group may read and edit the draft.
- **Rubric:** met with the least UI work.
- **Privacy:** weakest. A member's unfinished draft becomes visible to the whole group by
  default, which is what M5-B was written to prevent.
- **Cost:** low to medium.
- **Risk:** it silently reverses M5-B for every plan, and a plan without a group would need
  a separate rule.

## Recommendation

**B**, when the team chooses to close this rubric item. It meets the rubric with a real
two-account test, keeps M5-B as the default, and makes the sharing decision explicit rather
than implicit. A is acceptable only if the team records that the rubric item is interpreted
as satisfied by the anti-overwrite guarantee. C is not recommended because it reverses
M5-B by default.

## What any option needs before implementation

1. A decision from the team, recorded in `docs/DECISIONS.md` (M5-B is a team decision, not
   a coding choice).
2. A contract note for the changed authorization, since `docs/contract/` is the source of
   truth.
3. A two-account E2E test (two real identities, both editing one plan) alongside the
   existing PostgreSQL concurrency test.

## Not changed here

No authorization code, contract or test was modified for this memo. M5-B is neither
reversed nor declared superseded.
