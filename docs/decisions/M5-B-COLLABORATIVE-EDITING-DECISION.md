# M5-B product decision brief — collaborative editing

Status: **APPROVED — Option B (explicit per-plan sharing)**, by explicit Product Owner decision on 2026-12-21. This document records the decision and the approved design; implementation is tracked separately. The Product Owner approved the scope in section 5, including per-plan grants and revocation, owner-only Save, and preservation of the existing ETag/concurrency protections.

Prepared: 2026-12-21. Branch: `pa5-final-build`. HEAD:
`77e4a1fa9f75b405ff2d11a081838ae902df0bfe`.

## 1. Decision context

The remaining Stage 2 roadmap has one unresolved product decision before collaborative
editing can be implemented: whether F8 (“Editing a schedule together”) requires two distinct
authenticated accounts to edit the same draft, or is satisfied by one owner using the
existing stale-revision protection. `PA5_SCOPE_MATRIX.md` records this as an open question and
marks S7 `PARTIAL`, not `WORKING — VERIFIED`.

Existing team records do not decide the question:

- `docs/DECISIONS.md` M5-B (line 109) makes pre-Save drafts owner-private.
- `docs/decisions/M5-B_COLLABORATIVE_EDITING_OPTIONS.md` (line 3) is “open for decision”; its
  recommendation of explicit sharing is advice, not an approved change.
- `docs/decisions/M5-B_VERIFICATION_2026-12-21.md` (lines 102–106) states the question and
  leaves it to the product owner.
- `AI-LOG.md` repeatedly records that two-account editing is blocked pending M5-B.

The product owners decide scope and behaviour where the brief is silent; rubrics and fixed
rules belong to the lecturer (`AI-Travel-Planner-final-project-brief.pdf`, section 8). No
posted product-owner decision permitting a second editor or cutting editing together is
present in this repository. Therefore the current M5-B privacy rule remains in force until an
approval is recorded.

## 2. Exact rubric and brief evidence

Only short excerpts are quoted; line references use the PDF page numbering shown in the
file and source line numbering for local documents.

| Source | Exact excerpt | What it establishes |
|---|---|---|
| `PA#5 rubric — Final build and operations (23KTPM1).pdf`, criterion 2 p. 2, table row 7 | “Editing together — two accounts edit the same schedule at once; neither overwrites the other without warning” | The deployment walkthrough is explicitly a two-account scenario. |
| Same PDF, criterion 2 scoring band, p. 2 | “Two people editing the same schedule never lose each other's change silently.” | The scoring language again uses two people, and describes no silent loss. |
| Same PDF, “What you hand in”, p. 5 | “the accounts in ACCESS.md … a second member account for the group and editing together” | The required marking accounts include a second editor for this part. |
| `Final project — milestones, features and rubrics (23KTPM1).pdf`, F8 table p. 2 | “Two members / Two accounts edit the same schedule at once; neither loses the other's change without a warning.” | F8 names two members as the actors. |
| Same PDF, PA#6 B1 p. 7 | “F1–F11, each on the running build: 2 if it works, 1 if only in part … 0 if missing” | An owner-only implementation risks partial credit even if the conflict mechanism is sound. |
| `AI-Travel-Planner-final-project-brief.pdf`, section 4 p. 3, scope item 7 | “Editing a schedule together without overwriting each other.” | Confirms the feature is in the starting scope. |
| Same PDF, section 3 p. 2 | “The user reviews the schedule and the spending, may edit by hand, and presses Save. Only then is the schedule shared with the group.” | Publication remains owner-controlled and post-Save; it does not define pre-Save edit access. |
| Same PDF, section 4 p. 3 | “the authors' own order for cutting … promotional posts first, then the AI companion score, then editing together.” | Editing together is last in the cut order; no cut decision is recorded here. |
| `docs/DECISIONS.md` line 109 (M5-B) | “Only the plan owner can read or edit a draft before Save; every other caller, group member or not, receives the uniform `404 plan-not-found`.” | The current team decision forbids a second pre-Save editor. |
| `PA5_SCOPE_MATRIX.md` line 127 | “Whether ‘editing together’ is satisfied by owner-only editing with a conflict warning, or requires two distinct accounts to edit one schedule.” | The exact product question remains unresolved. |

**Requirement finding.** The authoritative wording consistently says two accounts/members edit
the same schedule at once, warns or rejects on a stale base revision, and expects no silent
loss. It does **not** state that an owner-only draft plus a self-conflict test satisfies the
scenario. A product owner could still approve Option A as a scope interpretation, but that
would be a scope decision, not a claim that the current literal rubric wording is already met.
The rubric fixes the bar; only the product owners can narrow or clarify scope, and their
decision must be posted and cited (`AI-Travel-Planner-final-project-brief.pdf`, section 8).

**Ambiguity limits.** The sources do not define “at once” as simultaneous requests, nor do they
name an authorization model. Near-concurrent edits from the same ETag and a stale-ETag conflict
are the operational interpretation used in existing tests and contracts. The sources also do
not literally use the words “draft”, “412”, or “If-Match” for F8; those mechanisms come from
the project's own draft lifecycle and Save contract. The second account's access mechanism is
therefore a product decision, not a quoted rubric requirement.

## 3. Current implementation and verified limitations

### What works today

- **Authentication is server-derived.** `AuthenticationGuard` verifies the bearer token and
  sets `request.user.userId` (`apps/api/src/auth/authentication.guard.ts` lines 24–43). Plan
  endpoints take the caller from that value, not a body field
  (`apps/api/src/plans/plans.controller.ts` lines 90–95, 146–150, 314–318).
- **Draft creation checks group membership.** `PlanDraftService.create` requires an existing
  group and an active member before associating a draft
  (`apps/api/src/plans/plan-draft.service.ts` lines 130–137; `requireActiveMember` lines
  369–380). Group membership uses `GroupMember.status === 'active'`
  (`apps/api/src/plans/domain/group-member.ts` lines 1–8;
  `apps/api/src/plans/repositories/group-store.group-member.repository.ts` lines 32–42).
- **Mandatory strong `If-Match`.** Missing `If-Match` is `428 precondition-required` and a
  weak, wildcard, multiple or malformed value is `400 invalid-if-match`
  (`apps/api/src/plans/plans.controller.ts` lines 151–170). The strong ETag is a revision UUID
  (`apps/api/src/plans/plan-draft.service.ts` lines 119–125), and GET/PATCH explicitly set the
  `ETag` response header (`apps/api/src/plans/plans.controller.ts` lines 116–131, 185–188).
- **Stale edits are rejected.** `PlanDraftService.update` compares the supplied ETag with the
  current revision and returns `412 plan-revision-conflict` including the current ETag
  (`apps/api/src/plans/plan-draft.service.ts` lines 269–288).
- **Atomic revision append.** `appendRevisionIfCurrent` runs in one Prisma transaction, takes
  `SELECT "currentRevisionId" FROM "Plan" WHERE id = … FOR UPDATE`, rechecks the pointer,
  inserts the revision, and conditionally moves the plan pointer; a lost race returns `null`
  and the caller returns `412` with the current ETag
  (`apps/api/src/plans/plan-draft.service.ts` lines 310–336;
  `apps/api/src/plans/repositories/prisma/prisma-plan.repository.ts` lines 235–301). The
  `(planId, etag)` and `(planId, revisionNumber)` unique constraints are additional protection
  (`apps/api/prisma/schema.prisma` lines 498–515).
- **Existing tests prove the mechanism for one caller.** D-11 covers `428`, D-12 stale `412`,
  D-14 revision/ETag advancement, and D-16 one winner and one `412` from two concurrent PATCHes
  (`apps/api/test/plans/draft-lifecycle.e2e-spec.ts` lines 308–402). The PostgreSQL integration
  test uses two real connections and asserts one winner, one revision 2 and no orphan revision
  (`apps/api/test/plans/concurrent-edit.integration-spec.ts` lines 75–119). The in-memory
  repository unit test also checks the losing append (`in-memory-plan.repository.spec.ts`
  lines 74–95). Save's stale precondition is covered by M6-SAVE-STALE and LC-09
  (`apps/api/test/plans/save-m6-rules.e2e-spec.ts` lines 561–590;
  `apps/api/test/plans/request-lifecycle.e2e-spec.ts` lines 389–404).
- **Web conflict handling exists.** `getDraft`/`updateDraft` send the verified token and
  `If-Match` (`apps/web/lib/api.ts` lines 661–704). `confirmAndSave` re-reads the draft from the
  backend rather than trusting the form, refuses to edit over a changed ETag, reconciles a lost
  PATCH response, reports `412` as a conflict, and returns `requiresReload`
  (`apps/web/app/plan/actions.ts` lines 375–390, 445–531, 598–616, 656–665). The form blocks
  retry until the latest version is loaded (`apps/web/components/travel/save-form.tsx` lines
  120–121, 334–344), and the candidates screen maps `PLAN_REVISION_CONFLICT` to a reload
  message (`apps/web/app/plan/[planId]/candidates/page.tsx` lines 41–43).
- **Save remains owner-only.** Ownership is checked before plan state is revealed and again at
  commit time, together with active group membership and revision identity
  (`apps/api/src/plans/plans.controller.ts` lines 352–375, 659–745). This agrees with the Save
  contract's explicit “Only the plan owner may save/publish” rule
  (`docs/contract/POST-plans-planId-save-contract.md` lines 17–34, 44–61).

### What does not work for F8

- **A second account cannot read the draft.** `PlanDraftService.get` calls `requireOwnedPlan`,
  which throws the uniform `404 plan-not-found` when `plan.ownerId !== userId`
  (`apps/api/src/plans/plan-draft.service.ts` lines 198–204, 385–411). D-06 asserts that
  another group member cannot read before Save and D-07 asserts the stranger response is
  indistinguishable from an unknown plan (`apps/api/test/plans/draft-lifecycle.e2e-spec.ts`
  lines 241–268).
- **A second account cannot edit.** PATCH takes the same `requireOwnedPlan` path before any ETag
  comparison (`apps/api/src/plans/plan-draft.service.ts` lines 269–277). D-13 asserts `404` for
  a group member's PATCH (`apps/api/test/plans/draft-lifecycle.e2e-spec.ts` lines 339–351).
  Therefore the rubric's two-account scenario cannot be performed at all.
- **Concurrency protection is not collaborative editing.** D-16 and the PostgreSQL row-lock test
  prove that one caller cannot silently overwrite another revision; they do not prove that two
  identities can both obtain the draft and submit edits. A `412` is unreachable for a second
  member because the earlier ownership gate returns `404`.
- **No sharing grant exists.** `Plan` carries an owner, optional group, current revision,
  status and trip/request metadata, but no per-plan editor grant or share flag
  (`apps/api/src/plans/domain/plan.ts` lines 29–61; `apps/api/prisma/schema.prisma` lines
  432–478). `GroupMember` carries only group/user, role, status and spending cap
  (`apps/api/src/plans/domain/group-member.ts` lines 1–8). There is no grant/revoke endpoint,
  repository method or UI.
- **No true two-account test exists.** D-16 uses two requests under the same owner token
  (`apps/api/test/plans/draft-lifecycle.e2e-spec.ts` lines 369–400); the PostgreSQL test calls
  the repository directly with one owner id (`apps/api/test/plans/concurrent-edit.integration-spec.ts`
  lines 75–119). The documented reproduction in `PA5_IMPLEMENTATION_PLAN.md` lines 206–218 is
  explicitly a design, marked `NOT VERIFIED`.
- **Web screens are owner-oriented.** The candidates page documents that only the owner can open
  it because the API returns a uniform 404
  (`apps/web/app/plan/[planId]/candidates/page.tsx` lines 59–77). There is no sharing control.
- **Revocation is undefined.** Since sharing does not exist, there is no grant to revoke and no
  rule for an edit form that was open when access ended.

This matches the project's own status: S7 is `PARTIAL` in `PA5_SCOPE_MATRIX.md` line 42, and
CF-22 is `Not Verified` because “B cannot edit at all” in `PA5_IMPLEMENTATION_PLAN.md` line 135.

## 4. Option A — owner-only editing

**Definition.** Keep M5-B unchanged. Only the owner can GET or PATCH a pre-Save draft. Other
members can read the published schedule after Save but cannot open or edit the draft.

| Dimension | Assessment |
|---|---|
| Rubric coverage | Preserves stale-revision protection but does not make the rubric's literal two-account scenario reachable. Could be claimed only if the product owner formally interprets F8 as the guarantee rather than the two-account walkthrough; the rubric itself does not support that interpretation. PA#6 B1 would likely see F8 as at most partial. |
| User experience | Simple and unambiguous for one editor. The group cannot review or help revise a draft before publication, which conflicts with the scenario of four friends planning together. |
| Authorization/data leak | Strongest: unpublished content never leaves the owner. The uniform `404` remains for all non-owners. |
| Database/API/UI | No schema, migration, endpoint or UI change. Existing contracts remain valid. |
| Concurrency | Existing `If-Match`, strong ETag, `412`, row lock and web reload flow stay intact, but are exercised only by one account against itself. |
| Migration/test scope | None. No new tests. Existing D-06/D-13 continue to assert the barrier. |
| Regression risk | Lowest. |
| Time relative to remaining Stage 2 | Zero implementation time; the remaining work is a posted scope decision and honest documentation of partial F8 coverage. |
| Consequences | The PA#5 walkthrough cannot demonstrate two accounts editing one schedule. The second marking account can observe a published schedule but not edit a draft. Criterion 2's top band and PA#6 F8 full credit are at risk; this must be recorded rather than described as verified. |

## 5. Option B — explicit per-plan sharing

**Definition.** The owner explicitly grants a selected active member of the plan's group the
right to read and edit one draft. Unshared drafts remain owner-private under M5-B. Shared
editing uses the same revision and `If-Match` mechanisms; publishing stays owner-only.

| Dimension | Assessment |
|---|---|
| Rubric coverage | Makes the literal two-account scenario demonstrable on the public build, including conflict and recovery, without removing the anti-overwrite guarantee. |
| User experience | The owner decides when collaborators may help, rather than exposing every unfinished draft. A shared editor can open, edit and see conflicts; only the owner sees the final Save control. |
| Authorization/data leak | Higher than A because the read surface widens. Risk is bounded by an explicit per-plan grant plus current group membership on every read and write; unrelated plans, groups and unshared drafts still return the uniform `404`. |
| Database | One additive grant record or Boolean plus selected editors. Per-plan editor grants are preferable to a group-wide Boolean because they express the owner's explicit choice and support revocation. |
| API | New owner-only grant/revoke endpoint; GET and PATCH authorization must consult the grant. Save stays unchanged. A contract note is required because the draft lifecycle is governed by `docs/contract/`. |
| Web UI | Owner-facing share/revoke control and a list of granted editors. Existing conflict/reload UI can be reused; it must be reached by a granted editor rather than only the owner. |
| Concurrency | No change to `appendRevisionIfCurrent`. Two identities can now reach the same stale ETag; one gets `412` naming the current ETag and can reload and retry. |
| Migration | Additive only. Default no grants, so existing drafts stay private; no data rewrite. |
| Test scope | Materially larger: authorization unit tests, two-identity API E2E, PostgreSQL grant/revocation and row-lock integration, and a two-session browser walkthrough. |
| Regression risk | Medium. Every draft read/write path must use the same authorization rule; Save and publication visibility must remain owner-controlled. |
| Time relative to remaining Stage 2 | Medium; larger than A but smaller than a group-wide role system or real-time co-editing. It is the first P0 technical gap in `docs/PA5_STAGE_2_3_COMPLETION_PLAN.md` lines 107–117. |

Option B is not group-wide implicit sharing. The existing memo's Option C (“any active member”)
would reverse M5-B by default and expose unfinished drafts to the whole group, so it is out of
scope for this decision brief.

## 6. Security and architecture implications

1. **Never infer edit rights from authentication alone.** A valid token proves identity, not
   access (`apps/api/src/auth/authentication.guard.ts` lines 24–43).
2. **Never infer edit rights from group membership alone.** Membership is necessary but not
   sufficient. The owner's explicit per-plan grant is the second condition.
3. **One authorization function for all draft reads and writes.** GET and PATCH must use the
   same rule so a shared editor cannot read but not write, or vice versa. Save keeps a
   separate owner-only rule as required by the Save contract.
4. **Uniform non-disclosure.** An absent plan, an unshared draft, a revoked grant, a grant to a
   different plan and membership in a different group should all produce the same
   `404 plan-not-found` problem, as M5-B requires. Do not add a `403` that reveals existence.
5. **Server-side identity.** Caller id comes only from the verified token. A request body must
   never be able to name the grantor, grantee, owner or group as proof of permission.
6. **Atomic revision mechanism stays authoritative.** The grant check is an authorization gate
   before the revision append; it is not a replacement for `If-Match` or `FOR UPDATE`.
7. **Revocation is a write-boundary rule.** The server rechecks the current grant and active
   membership on every GET/PATCH. Revocation cannot retroactively remove an already committed
   revision; an open form with a stale ETag must fail with `404` (access lost) or, if access was
   restored and the revision moved, `412`. It must never succeed on a revoked grant.
8. **Persisted, immutable history remains.** Revisions are append-only. Sharing does not merge
   two schedules or edit a revision in place; the second editor reloads and creates a later
   revision.
9. **Privacy of finished plans is unchanged.** Group visibility begins only at Save
   (`docs/contract/POST-plans-planId-save-contract.md` lines 29–30).

## 7. Approved option and explicit reasoning

**Approved option: Option B — explicit per-plan sharing.** The authoritative rubric asks for
two accounts editing one schedule and warns against silent loss. Option A protects the loss
condition but cannot perform the scenario; Option B makes it performable while preserving the
existing atomic revision mechanism and owner-only publishing. Per-plan opt-in preserves M5-B
as the default and avoids the privacy regression of group-wide sharing.

The Product Owner explicitly approved this recommendation on 2026-12-21. The original
owner-private M5-B entry in `docs/DECISIONS.md` is preserved as historical context and amended
with this decision; it is not silently superseded.

## 8. Implementation scope and acceptance tests for approved Option B

The approved minimum design is below. Implementation follows the draft authorization contract
and must not weaken the Save contract.

### Minimum design

- **Sharing is per plan, not group-wide.** Default is unshared/private. Only active members of
  the plan's group can be granted edit access, and only for that plan.
- **Grant and revoke belong to the plan owner alone.** The owner may grant or revoke named
  active group members. Revoking a member prevents future reads and writes immediately; it
  does not rewrite history or unpublish anything. The owner retains ownership, deletion and
  Save/publication rights.
- **One authorization rule** used by `GET /plans/:planId` and `PATCH /plans/:planId`: caller is
  the owner **or** the plan is shared with the caller **and** the caller is currently an active
  member of the plan's group. Any failure returns the existing uniform `404 plan-not-found`.
  The owner must also remain an active member under the current Save contract.
- **New owner-only endpoints** such as `GET/POST/DELETE /plans/:planId/editors` (names to be
  fixed in the contract). The body carries a user id to grant/revoke only after the server has
  verified the caller is the owner, the plan exists, the group exists and the target is an
  active member of that group. The body never supplies the caller identity or trust level.
- **No change to revision mechanics.** `If-Match` remains mandatory, the ETag remains the strong
  revision id, stale edits return `412` with the current ETag, and
  `appendRevisionIfCurrent` keeps its transaction and `FOR UPDATE` lock.
- **Revoked in-progress edit.** The next GET or PATCH fails with the uniform `404`. If access is
  restored before the next write and another revision was committed meanwhile, the stale write
  gets `412`; the client reloads and applies its change to the latest revision. Never replay a
  stale schedule automatically after re-grant.
- **Web UI.** Add a small owner-only share panel on the plan screen; granted editors use the
  existing candidates/review/save screens with the Save control hidden or refused for them.
  Existing conflict and reload UI is reused.

### Files likely to change after approval

- `apps/api/prisma/schema.prisma` plus a **new** migration adding a `PlanEditor` grant table
  (plan/user, with plan-scoped uniqueness and cascade on plan/user deletion). No committed
  migration is edited.
- `apps/api/src/plans/domain/` and `apps/api/src/plans/repositories/`: grant model, repository
  interface, Prisma and in-memory implementations.
- `apps/api/src/plans/plan-draft.service.ts`: replace the owner-only gate in `get` and `update`
  with the shared authorization rule; keep the existing `412` logic.
- `apps/api/src/plans/plans.controller.ts`: grant/revoke endpoints and owner-only Save checks
  unchanged.
- `apps/api/src/plans/plans.module.ts`: wire the new repository in both production and test
  compositions.
- `docs/contract/`: a note for the draft read/PATCH authorization and grant endpoints; the Save
  contract's owner-only publication rule stays as written.
- `apps/web/lib/api.ts`, `apps/web/app/plan/`, `apps/web/components/`: share controls and
  editor-aware navigation, reusing the current conflict flow.
- `docs/DECISIONS.md`: record the approved amendment to M5-B. `AI-LOG.md`, `PA5_SCOPE_MATRIX.md`
  and the implementation plan reflect the test evidence only after implementation.

### Acceptance tests

IDs are proposed and are being added as real tests during implementation, never by weakening
D-06/D-13 or any existing test.

**API unit / service tests (U-01..U-05)**

- U-01: owner reads and patches a shared draft successfully.
- U-02: active group member with an explicit grant passes the shared authorization rule.
- U-03: active group member without a grant, inactive/revoked member, user outside the group,
  and a grant for another plan or group all fail with the uniform `404`.
- U-04: stale `If-Match` produces `412` with the current ETag; missing/malformed `If-Match`
  produces `428`/`400`; no revision is appended on failure.
- U-05: grant/revoke is owner-only; a non-owner, including a shared editor, cannot grant or
  revoke. A grant target must be an active member of the plan's group.

**API E2E tests (E-01..E-06)**

- E-01 (rubric 1): owner can edit and save; publication contains the validated latest revision.
- E-02 (rubric 2): explicitly shared group member can GET and PATCH the same draft with their
  own token; both see the same starting ETag.
- E-03 (rubric 3): non-shared active group member cannot GET or PATCH (`404` uniform with an
  unknown plan).
- E-04 (rubric 4): user outside the group cannot GET or PATCH (`404`).
- E-05 (rubric 5): a body claiming another `userId`, owner, group, editor grant or elevated role
  cannot forge access; identity remains token-derived.
- E-06 (rubric 6): after revocation, the former editor's GET and PATCH are `404`; an already
  rendered form cannot save. Re-grant does not make a stale ETag writable.

**PostgreSQL integration tests (I-01..I-04)**

- I-01 (rubric 7): two real identities/editors begin from the same ETag; concurrent PATCHes on
  two connections yield exactly one `200` and one `412` with the current ETag. The loser writes
  no revision and the winner's content survives.
- I-02 (rubric 8): stale strong ETag returns `412` and names the current ETag; the revision
  count increases only for the winner.
- I-03 (rubrics 9, 11): a granted editor of plan A cannot read/write plan B in the same group,
  and a member of group B with a grant-shaped id for group A is refused.
- I-04 (rubric 6): revocation is visible immediately to a fresh repository read, and a PATCH
  after revocation writes no revision.

**API E2E recovery and regression tests (E-07..E-08)**

- E-07 (rubric 9): after receiving `412`, the losing editor GETs the current ETag, re-applies
  their change and PATCHes successfully; final draft contains both the winner's and loser's
  changes.
- E-08 (rubric 10 and 12): Save confirmation, idempotent replay, existing-publication handling,
  validator/budget refusals, owner-only Save, D-06/D-13's privacy default for unshared drafts,
  group publications and unrelated plan features still behave as before.

**Browser E2E / local walkthrough (B-01..B-03)**

- B-01: in two signed-in browser sessions, the owner grants an active group member access to
  one draft and the member opens and edits that same draft.
- B-02: both sessions hold the same revision; one edit succeeds and the other sees the conflict
  and reload control, then reloads, re-applies and succeeds without silently overwriting.
- B-03: an unshared draft and a revoked editor show the same not-found screen; the shared editor
  never sees the owner's Save control. Then repeat the two-account walkthrough on the public
  deployment and record the observed plan id, revision and ETag.

Test layers are complementary: unit tests pin authorization branches, E2E tests prove real
token and HTTP behaviour, PostgreSQL integration proves the row lock under real concurrent
connections, and browser tests prove the two-session UX and conflict recovery. No test may be
edited to turn an authorization failure into a pass.

## 9. Consequences of choosing Option A

- M5-B remains unchanged and drafts stay private; implementation and regression risk stay low.
- The two-account F8 walkthrough cannot be performed on the public deployment. The second
  marking account can only observe a publication after Save.
- The anti-overwrite guarantee remains real for repeated edits by one owner, but a second
  editor cannot participate; this is a privacy choice, not proof of collaborative editing.
- F8 should be reported as `PARTIAL` and CF-22 as `NOT VERIFIED`. Do not claim S7 complete or
  full PA#6 B1 credit for F8.
- A product-owner decision accepting this interpretation must be posted and cited in `PA5.md`;
  without it, the rubric wording remains unmet.
- If the decision changes later, Option B's design and tests above remain available, but the
  remaining Stage 2 time shrinks.

## 10. Product-owner approval

**Decision status: APPROVED — Option B (explicit per-plan sharing).**

The Product Owner explicitly approved Option B on 2026-12-21, including:

- owner-controlled grant and revoke of draft-edit access to selected members of the plan's group;
- access scoped to one specific draft and revoked on the next authorized request;
- owner-only Save/publish unchanged;
- mandatory `If-Match`, strong ETags, stale `412` conflicts and atomic revision append unchanged;
- private-by-default drafts and uniform not-found behavior for unauthorized callers.

The approval source for this repository is this decision record. The original owner-private
decision is retained in `docs/DECISIONS.md` M5-B with the amendment and rationale. Public
deployment verification is not implied by this approval and must be recorded separately.
