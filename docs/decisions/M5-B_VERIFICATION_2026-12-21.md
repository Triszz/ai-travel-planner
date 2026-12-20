# M5-B read-only verification (2026-12-21)

Status: **analysis only.** No authorization code, contract, schema or test was changed to
produce this. M5-B is neither reversed nor declared superseded.

This note answers the questions an implementation would have to settle. Where a statement is
read directly from a file it is marked **fact**; where it is my reading of the requirement it
is marked **interpretation**.

## 1. What M5-B requires or prohibits

**Fact** (`docs/DECISIONS.md` line 109): "Only the plan owner can read or edit a draft before
Save; every other caller, group member or not, receives the uniform `404 plan-not-found`. The
group-visible schedule exists only after Save (publication)."

**Fact** (`apps/api/src/plans/plan-draft.service.ts`, `requireOwnedPlan`): `get` and `update`
both go through it, and it throws `planNotFound()` when `plan.ownerId !== userId`. Save
(`plans.controller.ts`) re-checks ownership before publishing.

**Fact** (test D-13 in `apps/api/test/plans/draft-lifecycle.e2e-spec.ts`): a non-owner's
`PATCH` gets `404` with type `plan-not-found`.

So M5-B **prohibits**: any read or write of another member's pre-Save draft, including by a
member of the same group. It **requires**: the uniform `404`, so a non-owner cannot even tell
whether a plan exists.

## 2. What the PA5 rubric requires

**Fact** (rubric, criterion 2, part 7 "Editing together"): "two accounts edit the same
schedule at once; neither overwrites the other without warning", and in the scoring band:
"Two people editing the same schedule never lose each other's change silently."

The brief's scope part 7 says the same: "Editing a schedule together without overwriting each
other."

## 3. Does the current model satisfy it?

**Fact**: the anti-loss mechanism is real. Since `8e2d0aa`,
`PrismaPlanRepository.appendRevisionIfCurrent` opens a transaction, takes
`SELECT ... FOR UPDATE` on the plan row, re-checks `currentRevisionId`, inserts the revision and
moves the pointer. A stale `If-Match` gets `412 PLAN_REVISION_CONFLICT` naming the current ETag.

**Fact**: a second account cannot edit at all (D-13), so the two-account scenario cannot be
performed.

**Interpretation**: the guarantee is satisfied *for one account*, and the rubric's scenario is
not reachable. A marker could reasonably accept "the mechanism is proven" or could insist on
two real accounts; the rubric's wording ("two accounts edit the same schedule at once") favours
the second reading. This is the exact question that needs the product owner.

## 4. Is Option B (explicit sharing) sufficient?

**Interpretation: yes, if the sharing is per plan and the owner still controls it.** Option B
makes a draft editable by a group's active members only after the owner shares it, so:

- the rubric scenario becomes performable with two real accounts;
- M5-B's intent survives as the *default* (unshared drafts stay private), rather than as an
  absolute;
- the uniform `404` can stay for unshared drafts, so nothing about a private draft leaks.

Option C (group-wide access with no opt-in) also makes the scenario performable but reverses
M5-B by default, which is why the existing memo does not recommend it.

## 5. Minimum safe authorization and data-model change

**Interpretation**, the smallest change that makes the rubric scenario real:

1. **Data model**: either a `sharedWithGroup Boolean` on `Plan` (default `false`), or no new
   column at all - a plan that belongs to a group could be shared by an explicit owner action
   recorded as an event. A boolean column is the smaller, clearer option and is additive.
2. **Authorization**: in `requireOwnedPlan`, replace the single ownership test with: the caller
   is the owner, **or** the plan is shared **and** the caller is an active member of the plan's
   group. The uniform `404` stays for everyone else, so the non-member answer does not change.
3. **Save stays owner-only** (or is deliberately widened): Save publishes to the group, so it
   is a different permission from editing the draft.
4. **API contract**: one owner-only endpoint to set the share flag (`PATCH /plans/:id/share`
   or a field on the existing update), documented in `docs/contract/`.

## 6. Tests that must prove two accounts can collaborate

- **Two real identities**: register two accounts, both active in one group; account A creates
  the plan, shares it; account B reads and edits it successfully.
- **No silent loss**: A and B both hold the same ETag; the second `PATCH` gets `412` with the
  current ETag, and the first edit is still in the revision history.
- **Isolation**: B cannot read or edit an *unshared* draft of A (still `404`), and a member of
  another group cannot read a shared one.
- **Withdrawal**: after A unshares, B's next edit is `404` again.
- **Persistence**: the same scenario against PostgreSQL, since the row lock is the witness.

## 7. Implications of Option B

- **Migration**: one additive column with a default, or none. No data rewrite.
- **API**: the authorization branch, a share endpoint, and a contract note.
- **UI**: a share control on the plan page, and the editor must handle a `412` for a second
  account (it already re-reads and reports the conflict).
- **Concurrency**: the existing row lock already serialises the two editors; the change adds no
  new race, but the two-account path must be tested under PostgreSQL rather than the in-memory
  repository, which is synchronous and hides the race.
- **Risk**: every edit path must be re-checked against the new rule, and Save's owner-only rule
  must stay distinct from draft editing.

## The decision that needs the product owner

**Is the rubric's "two accounts edit the same schedule" satisfied by an owner-only draft with
a proven anti-overwrite guarantee (Option A), or does it require a second account to be able
to edit (Option B)?** Option B additionally needs the team's approval to amend M5-B, since it
changes a recorded decision.
