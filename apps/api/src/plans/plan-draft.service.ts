import { randomUUID } from 'node:crypto';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  calculateBudget,
  BudgetCalculationError,
} from './domain/budget-calculator.js';
import type { UserDirectory } from '../auth/users/user-directory.js';
import type { BudgetResult } from './domain/budget-calculator.js';
import type { BudgetDataProvider } from './domain/budget-data-provider.js';
import type { GroupMember } from './domain/group-member.js';
import type { PlanEditor } from './domain/plan-editor.js';
import type { Plan, PlanMode } from './domain/plan.js';
import type { PlanRevision } from './domain/plan-revision.js';
import type { JsonValue } from './domain/json-value.js';
import type { Schedule } from './domain/schedule.js';
import { isPlanId } from './plan-id.js';
import type { PlanningRequestRepository } from './repositories/planning-request.repository.js';
import type { CreatePlanInput, UpdatePlanInput } from './plan-draft.request.js';
import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { PlanEditorRepository } from './repositories/plan-editor.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import type {
  PlanRepository,
  ScheduleGeneration,
} from './repositories/plan.repository.js';
import { ShortlistBindingError } from './repositories/plan.repository.js';
import type { PlanRevisionRepository } from './repositories/plan-revision.repository.js';
import type { PublicationRepository } from './repositories/publication.repository.js';

/**
 * The draft between the agent run and Save.
 *
 * A draft is an ordinary plan revision with `status: 'draft'`. Drafts are
 * private by default: the owner may read/edit, and a non-owner may do so only
 * with an explicit per-plan grant and current active membership in the plan's
 * group (M5-B Option B). Everyone else gets the same `404 plan-not-found` as
 * for a plan that does not exist. Publication stays owner-only (M5-A .. M5-C).
 */

export interface PlanDraftView {
  readonly planId: string;
  readonly groupId: string | null;
  /** owner for the plan owner, editor for an explicit grant holder. */
  readonly access: 'owner' | 'editor';
  readonly status: Plan['status'];
  readonly revision: number;
  readonly etag: string;
  readonly schedule: Schedule;
  readonly cost: CostPreview;
}

export type CostPreview =
  | ({ readonly status: 'computed' } & BudgetResult)
  | { readonly status: 'unavailable'; readonly reason: string };

/**
 * The cost frozen into a publication at Save.
 *
 * It is what the validator accepted at that moment, read back from the stored
 * response, never recomputed: a later price or membership change must not
 * rewrite what a saved plan was approved at.
 */
export interface PublishedCost {
  readonly currency: 'VND';
  readonly groupTotal: number;
  readonly groupBudget: number | null;
  readonly lowestMemberSpendingCap: number | null;
  readonly memberSpending: readonly {
    readonly memberId: string;
    readonly amount: number;
    readonly withinCap: boolean;
  }[];
  readonly withinGroupBudget: boolean;
  readonly withinMemberCaps: boolean;
}

export interface GroupPublicationView {
  readonly publicationId: string;
  readonly planId: string;
  readonly groupId: string;
  readonly planRevision: number;
  readonly publishedAt: string;
  readonly schedule: Schedule | null;
  /** `null` when the stored response carries no readable cost. */
  readonly cost: PublishedCost | null;
}

export interface PlanEditorView {
  readonly userId: string;
  readonly displayName: string;
  readonly status: GroupMember['status'];
  readonly createdAt: string;
}

export interface PlanEditorsView {
  readonly planId: string;
  readonly editors: readonly PlanEditorView[];
}

export interface PlanDraftDependencies {
  readonly plans: PlanRepository;
  readonly revisions: PlanRevisionRepository;
  readonly publications: PublicationRepository;
  readonly groups: GroupRepository;
  readonly groupMembers: GroupMemberRepository;
  readonly planEditors: PlanEditorRepository;
  readonly users: UserDirectory;
  readonly budgetData: BudgetDataProvider;
  readonly planningRequests: PlanningRequestRepository;
}

function planNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'plan-not-found',
    code: 'PLAN_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested plan was not found.',
  });
}

function invalidPlanId(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-plan-id',
    code: 'INVALID_PLAN_ID',
    title: 'Bad Request',
    detail: 'The planId must be a valid UUID.',
  });
}

function groupNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'group-not-found',
    code: 'GROUP_NOT_FOUND',
    title: 'Not Found',
    detail: 'The group does not exist or you are not an active member of it.',
  });
}

function planStateConflict(
  detail: string,
  state: 'PLAN_ARCHIVED' | 'PLAN_DELETED',
): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 409,
    type: 'plan-state-conflict',
    code: 'PLAN_STATE_CONFLICT',
    title: 'Conflict',
    detail,
    extensions: { state },
  });
}

const UNKNOWN_DISPLAY_NAME = 'Unknown user';

/**
 * The strong ETag of a revision.
 *
 * The revision id is a UUID and never reused, so the value changes on every
 * edit and identifies exactly one revision of exactly one plan.
 */
function etagOf(revision: PlanRevision): string {
  return `"revision-${revision.id}"`;
}

export class PlanDraftService {
  constructor(private readonly dependencies: PlanDraftDependencies) {}

  /** `generation` is server-only: F5 Stage 2 creating its own plan. */
  async create(
    userId: string,
    input: CreatePlanInput,
    generation?: ScheduleGeneration,
  ): Promise<PlanDraftView> {
    // A requested group must exist and the caller must be an active member,
    // otherwise another user's group data could be reached through a draft.
    if (input.groupId !== null) {
      await this.requireActiveMember(userId, input.groupId);
    }

    // The request identity is checked against what the server recorded when it
    // opened the request, and the *stored* mode is what the plan gets. A body
    // can therefore not relabel a request, and an id the server never minted is
    // refused instead of being stored as if it were real.
    const lifecycle = await this.verifyPlanningRequest(userId, input);

    const planId = randomUUID();
    const revision: PlanRevision = {
      id: randomUUID(),
      planId,
      revisionNumber: 1,
      content: input.schedule as unknown as JsonValue,
      etag: '',
      createdAt: new Date(),
    };

    revision.etag = etagOf(revision);

    const plan: Plan = {
      id: planId,
      ownerId: userId,
      groupId: input.groupId,
      currentRevisionId: revision.id,
      currentRevisionNumber: revision.revisionNumber,
      status: 'draft',
      trip: input.trip,
      // Set once, here, and never rewritten by an edit: Save reads them from
      // the stored plan, so a client cannot re-attribute a request later.
      // Both come from the verified registry row, never from the body.
      ...(lifecycle === null
        ? {}
        : { requestId: lifecycle.requestId, mode: lifecycle.mode }),
      ...(input.shortlistRunId === undefined || input.shortlistRunId === null
        ? {}
        : { shortlistRunId: input.shortlistRunId }),
    };

    // One write: a revision belongs to a plan, so neither row can be stored
    // alone. A failure leaves no half-created draft.
    try {
      await this.dependencies.plans.createWithFirstRevision(
        plan,
        revision,
        generation,
      );
    } catch (error) {
      if (error instanceof ShortlistBindingError) {
        if (error.reason === 'not-confirmed') {
          throw new ProblemDetailsException({
            status: 409,
            type: 'shortlist-not-confirmed',
            code: 'SHORTLIST_NOT_CONFIRMED',
            title: 'Conflict',
            detail:
              'The candidate shortlist must be confirmed before a schedule can be created.',
          });
        }

        throw new ProblemDetailsException({
          status: 404,
          type: 'shortlist-not-found',
          code: 'SHORTLIST_NOT_FOUND',
          title: 'Not Found',
          detail:
            'The requested shortlist was not found for this owner and group.',
        });
      }

      // A concurrent create with the same request id loses on the unique
      // index. It is the same answer as the sequential case: one request,
      // one plan. Anything else is rethrown unchanged.
      if (
        lifecycle !== null &&
        (await this.dependencies.plans.findByRequestId(lifecycle.requestId)) !==
          null
      ) {
        throw new ProblemDetailsException({
          status: 400,
          type: 'invalid-request-lifecycle',
          code: 'INVALID_REQUEST_LIFECYCLE',
          title: 'Bad Request',
          detail: 'This request has already been used to create a plan.',
          extensions: { field: 'requestId' },
        });
      }

      throw error;
    }

    return this.toView(plan, revision, userId);
  }

  async get(userId: string, planId: string): Promise<PlanDraftView> {
    const { plan, revision } = await this.requireOwnedPlan(userId, planId);

    return this.toView(plan, revision, userId);
  }

  /**
   * The verified lifecycle identity of a draft, or null when it is unmeasured.
   *
   * A request id is only accepted when the server minted it (it is in the
   * registry), the caller opened it (same owner), and the body did not claim a
   * different mode than the one recorded. The returned mode is the stored one,
   * so the caller's value can only ever be an echo of the truth.
   */
  private async verifyPlanningRequest(
    userId: string,
    input: CreatePlanInput,
  ): Promise<{ requestId: string; mode: PlanMode } | null> {
    if (input.requestId === null) {
      return null;
    }

    const stored = await this.dependencies.planningRequests.findById(
      input.requestId,
    );

    const invalid = (detail: string): ProblemDetailsException =>
      new ProblemDetailsException({
        status: 400,
        type: 'invalid-request-lifecycle',
        code: 'INVALID_REQUEST_LIFECYCLE',
        title: 'Bad Request',
        detail,
        extensions: { field: 'requestId' },
      });

    if (stored === null) {
      throw invalid('requestId was not issued by this server.');
    }

    // Someone else's request is reported as unknown, not as forbidden: an
    // existing id of another user must not be distinguishable from a fake one.
    if (stored.ownerId !== userId) {
      throw invalid('requestId was not issued by this server.');
    }

    if (stored.mode === null || stored.mode !== input.mode) {
      throw invalid('mode does not match the mode the request was opened in.');
    }

    // One request backs at most one plan. The unique index enforces it under
    // concurrency; this check gives the ordinary case a clear answer.
    if (
      (await this.dependencies.plans.findByRequestId(stored.requestId)) !== null
    ) {
      throw invalid('This request has already been used to create a plan.');
    }

    return { requestId: stored.requestId, mode: stored.mode };
  }

  /**
   * Replaces the schedule with a new revision.
   *
   * This is both confirmations: pin/remove sends the surviving stops, and the
   * review step sends whatever the user edited. Save then validates the exact
   * revision identified by its `If-Match`.
   */
  async update(
    userId: string,
    planId: string,
    ifMatch: string,
    input: UpdatePlanInput,
  ): Promise<PlanDraftView> {
    const { plan, revision } = await this.requireOwnedPlan(userId, planId);

    if (revision.etag !== ifMatch) {
      throw new ProblemDetailsException({
        status: 412,
        type: 'plan-revision-conflict',
        code: 'PLAN_REVISION_CONFLICT',
        title: 'Precondition Failed',
        detail: 'The plan has changed since the supplied revision.',
        headers: { ETag: revision.etag },
      });
    }

    if (plan.status !== 'draft') {
      throw new ProblemDetailsException({
        status: 409,
        type: 'plan-state-conflict',
        code: 'PLAN_STATE_CONFLICT',
        title: 'Conflict',
        detail: 'The plan is not in a state that allows editing.',
        extensions: {
          state: plan.status === 'archived' ? 'PLAN_ARCHIVED' : 'PLAN_DELETED',
        },
      });
    }

    const nextRevision: PlanRevision = {
      id: randomUUID(),
      planId,
      revisionNumber: revision.revisionNumber + 1,
      content: input.schedule as unknown as JsonValue,
      etag: '',
      createdAt: new Date(),
    };

    nextRevision.etag = etagOf(nextRevision);

    // One conditional write: the revision is appended only while the plan
    // still points at the revision this caller read. A concurrent edit that
    // already moved it leaves nothing written, and this caller gets the same
    // 412 a stale ETag gets, rather than silently overwriting the other edit.
    const updatedPlan = await this.dependencies.plans.appendRevisionIfCurrent(
      planId,
      revision.id,
      nextRevision,
    );

    if (updatedPlan === null) {
      const current = await this.dependencies.revisions.findById(
        plan.currentRevisionId ?? '',
      );

      throw new ProblemDetailsException({
        status: 412,
        type: 'plan-revision-conflict',
        code: 'PLAN_REVISION_CONFLICT',
        title: 'Precondition Failed',
        detail: 'The plan has changed since the supplied revision.',
        ...(current === null ? {} : { headers: { ETag: current.etag } }),
      });
    }

    return this.toView(updatedPlan, nextRevision, userId);
  }

  /** The owner's current editor grants, with the members' current status. */
  async listEditors(userId: string, planId: string): Promise<PlanEditorsView> {
    const plan = await this.requireOwnedEditablePlan(userId, planId);
    const grants = await this.dependencies.planEditors.findByPlanId(plan.id);
    const members = await this.dependencies.groupMembers.findByGroupId(
      plan.groupId ?? '',
    );
    const users = await this.dependencies.users.findByIds(
      grants.map((grant) => grant.userId),
    );
    const names = new Map(users.map((user) => [user.id, user.displayName]));
    const statuses = new Map(
      members.map((member) => [member.userId, member.status]),
    );

    return {
      planId: plan.id,
      editors: grants.map((grant) => ({
        userId: grant.userId,
        displayName: names.get(grant.userId) ?? UNKNOWN_DISPLAY_NAME,
        status: statuses.get(grant.userId) ?? 'inactive',
        createdAt: grant.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Grants one active member access to one draft. Returns `null` when the
   * grant already existed, so the controller can answer idempotently.
   */
  async grantEditor(
    userId: string,
    planId: string,
    targetUserId: string,
  ): Promise<PlanEditor | null> {
    const plan = await this.requireOwnedEditablePlan(userId, planId);

    if (targetUserId === userId || plan.groupId === null) {
      throw planNotFound();
    }

    const group = await this.dependencies.groups.findById(plan.groupId);

    if (group === null) {
      throw planNotFound();
    }

    const member = await this.dependencies.groupMembers.findByGroupAndUser(
      plan.groupId,
      targetUserId,
    );

    if (!member || member.status !== 'active') {
      throw planNotFound();
    }

    const existing = await this.dependencies.planEditors.findByPlanAndUser(
      plan.id,
      targetUserId,
    );

    if (existing) {
      return null;
    }

    const granted = await this.dependencies.planEditors.create({
      planId: plan.id,
      userId: targetUserId,
    });

    if (!granted) {
      throw planNotFound();
    }

    return granted;
  }

  /** Revokes one grant. Always succeeds for an owner, even if no row exists. */
  async revokeEditor(
    userId: string,
    planId: string,
    targetUserId: string,
  ): Promise<void> {
    await this.requireOwnedEditablePlan(userId, planId);

    await this.dependencies.planEditors.delete(planId, targetUserId);
  }

  /** The group's published schedules, for its current active members only. */
  async listGroupPublications(
    userId: string,
    groupId: string,
  ): Promise<{ items: GroupPublicationView[]; total: number }> {
    await this.requireActiveMember(userId, groupId);

    const publications =
      await this.dependencies.publications.findByGroupId(groupId);

    const items = publications.map((publication) => ({
      publicationId: publication.id,
      planId: publication.planId,
      groupId: publication.groupId,
      planRevision:
        typeof publication.responseBody === 'object' &&
        publication.responseBody !== null &&
        'planRevision' in publication.responseBody &&
        typeof publication.responseBody.planRevision === 'number'
          ? publication.responseBody.planRevision
          : 0,
      publishedAt: publication.publishedAt.toISOString(),
      schedule: toScheduleOrNull(publication.snapshot),
      cost: toPublishedCostOrNull(publication.responseBody),
    }));

    return { items, total: items.length };
  }

  private async requireActiveMember(
    userId: string,
    groupId: string,
  ): Promise<void> {
    const group = await this.dependencies.groups.findById(groupId);

    const member = await this.dependencies.groupMembers.findByGroupAndUser(
      groupId,
      userId,
    );

    if (!group || !member || member.status !== 'active') {
      throw groupNotFound();
    }
  }

  /**
   * The plan and its current revision, or the uniform 404.
   *
   * The shared draft rule is centralized here: the owner is always allowed;
   * another caller needs both an active grant for this plan and a still-active
   * membership in the plan's group. All three conditions are re-read on every
   * request, so revocation and leaving the group take effect immediately.
   */
  private async requireOwnedPlan(
    userId: string,
    planId: string,
  ): Promise<{ plan: Plan; revision: PlanRevision }> {
    if (!isPlanId(planId)) {
      throw invalidPlanId();
    }

    const plan = await this.dependencies.plans.findById(planId);

    if (!plan) {
      throw planNotFound();
    }

    if (plan.ownerId !== userId) {
      if (plan.groupId === null) {
        throw planNotFound();
      }

      const group = await this.dependencies.groups.findById(plan.groupId);
      const membership =
        await this.dependencies.groupMembers.findByGroupAndUser(
          plan.groupId,
          userId,
        );
      const grant = await this.dependencies.planEditors.findByPlanAndUser(
        plan.id,
        userId,
      );

      if (!group || !membership || membership.status !== 'active' || !grant) {
        throw planNotFound();
      }
    }

    const revision = await this.dependencies.revisions.findById(
      plan.currentRevisionId,
    );

    if (!revision) {
      throw planNotFound();
    }

    return { plan, revision };
  }

  /** Owner-only plan lookup for grant administration. */
  private async requireOwnedEditablePlan(
    userId: string,
    planId: string,
  ): Promise<Plan> {
    if (!isPlanId(planId)) {
      throw invalidPlanId();
    }

    const plan = await this.dependencies.plans.findById(planId);

    if (!plan || plan.ownerId !== userId) {
      throw planNotFound();
    }

    if (plan.status === 'archived' || plan.status === 'deleted') {
      throw planStateConflict(
        'The plan is not in a state that allows editing.',
        plan.status === 'archived' ? 'PLAN_ARCHIVED' : 'PLAN_DELETED',
      );
    }

    return plan;
  }

  private async toView(
    plan: Plan,
    revision: PlanRevision,
    callerId: string,
  ): Promise<PlanDraftView> {
    return {
      planId: plan.id,
      groupId: plan.groupId,
      access: plan.ownerId === callerId ? 'owner' : 'editor',
      status: plan.status,
      revision: revision.revisionNumber,
      etag: revision.etag,
      schedule: revision.content as unknown as Schedule,
      cost: await this.previewCost(revision),
    };
  }

  /**
   * The cost of the draft, computed by plain code.
   *
   * A preview never blocks the read: when the data it needs is missing (an
   * unknown item price, no active member) it says so, and Save still makes the
   * authoritative decision with the same calculator.
   */
  private async previewCost(revision: PlanRevision): Promise<CostPreview> {
    try {
      const budgetInput = await this.dependencies.budgetData.loadBudgetInput(
        revision.content as unknown as Schedule,
        {
          planId: revision.planId,
          revisionId: revision.id,
          revisionNumber: revision.revisionNumber,
        },
      );

      const result = calculateBudget({
        schedule: revision.content as unknown as Schedule,
        ...budgetInput,
      });

      return { status: 'computed', ...result };
    } catch (error) {
      if (error instanceof BudgetCalculationError) {
        return { status: 'unavailable', reason: error.code };
      }

      // A draft with no group has no group budget to compare against yet.
      return { status: 'unavailable', reason: 'budget-data-unavailable' };
    }
  }
}

/** The cost stored in a publication's response, or `null` when unreadable. */
function toPublishedCostOrNull(body: unknown): PublishedCost | null {
  if (typeof body !== 'object' || body === null || !('cost' in body)) {
    return null;
  }

  const cost = (body as { cost: unknown }).cost;

  if (typeof cost !== 'object' || cost === null) {
    return null;
  }

  const value = cost as Record<string, unknown>;
  const nullableNumber = (field: unknown) =>
    field === null || (typeof field === 'number' && Number.isFinite(field));

  if (
    typeof value.groupTotal !== 'number' ||
    !nullableNumber(value.groupBudget) ||
    !nullableNumber(value.lowestMemberSpendingCap) ||
    typeof value.withinGroupBudget !== 'boolean' ||
    typeof value.withinMemberCaps !== 'boolean' ||
    !Array.isArray(value.memberSpending)
  ) {
    return null;
  }

  const memberSpending: PublishedCost['memberSpending'][number][] = [];

  for (const entry of value.memberSpending as unknown[]) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      typeof (entry as { memberId?: unknown }).memberId !== 'string' ||
      typeof (entry as { amount?: unknown }).amount !== 'number' ||
      typeof (entry as { withinCap?: unknown }).withinCap !== 'boolean'
    ) {
      return null;
    }

    const { memberId, amount, withinCap } = entry as {
      memberId: string;
      amount: number;
      withinCap: boolean;
    };

    memberSpending.push({ memberId, amount, withinCap });
  }

  return {
    currency: 'VND',
    groupTotal: value.groupTotal,
    groupBudget: value.groupBudget as number | null,
    lowestMemberSpendingCap: value.lowestMemberSpendingCap as number | null,
    memberSpending,
    withinGroupBudget: value.withinGroupBudget,
    withinMemberCaps: value.withinMemberCaps,
  };
}

/** The published snapshot as a schedule, or `null` when it is not one. */
function toScheduleOrNull(snapshot: unknown): Schedule | null {
  if (
    typeof snapshot === 'object' &&
    snapshot !== null &&
    'days' in snapshot &&
    Array.isArray(snapshot.days)
  ) {
    return snapshot as unknown as Schedule;
  }

  return null;
}
