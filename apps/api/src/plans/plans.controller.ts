import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthenticationGuard } from '../auth/authentication.guard.js';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { CLOCK, type Clock } from '../common/clock.js';
import { callerId } from '../groups/caller-id.js';
import { WeatherProviderError } from '../weather/forecast.js';
import { vietnamDateOf } from './domain/schedule-rules.js';

import type { PlanRepository } from './repositories/plan.repository.js';
import type { GroupMemberRepository } from './repositories/group-member.repository.js';
import type { GroupRepository } from './repositories/group.repository.js';
import {
  PLAN_REPOSITORY,
  PLAN_REVISION_REPOSITORY,
  GROUP_REPOSITORY,
  GROUP_MEMBER_REPOSITORY,
  PUBLICATION_REPOSITORY,
} from './repositories/repository.tokens.js';
import { DefaultPlanValidator } from './domain/plan-validator.impl.js';
import type { PlanRevisionRepository } from './repositories/plan-revision.repository.js';
import type { PublicationRepository } from './repositories/publication.repository.js';
import { InMemoryStore } from './repositories/in-memory/in-memory.store.js';
import { createProblemDetailsResponse } from '../common/http/problem-details-response.js';
import { PlanDraftService } from './plan-draft.service.js';
import {
  parseCreatePlanBody,
  parseUpdatePlanBody,
  PlanDraftRequestError,
} from './plan-draft.request.js';
import {
  grantCreated,
  isPlanEditorId,
  parsePlanEditorBody,
  PlanEditorRequestError,
} from './plan-editor.request.js';
import { isPlanId, isStrongEtag } from './plan-id.js';
import type { TelemetryRecorder } from '../observability/recorder.js';
import {
  TELEMETRY_SINK,
  telemetryRecorderFor,
} from '../observability/telemetry.module.js';
import type { TelemetrySink } from '../observability/sink.js';

@Controller('plans')
@UseGuards(AuthenticationGuard)
export class PlansController {
  private readonly telemetry: TelemetryRecorder;

  constructor(
    @Inject(PLAN_REPOSITORY)
    private readonly planRepository: PlanRepository,

    @Inject(GROUP_MEMBER_REPOSITORY)
    private readonly groupMemberRepository: GroupMemberRepository,

    @Inject(GROUP_REPOSITORY)
    private readonly groupRepository: GroupRepository,

    @Inject(PLAN_REVISION_REPOSITORY)
    private readonly planRevisionRepository: PlanRevisionRepository,

    private readonly planValidator: DefaultPlanValidator,

    @Inject(PUBLICATION_REPOSITORY)
    private readonly publicationRepository: PublicationRepository,

    private readonly store: InMemoryStore,

    private readonly planDrafts: PlanDraftService,
    @Inject(TELEMETRY_SINK) sink: TelemetrySink,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.telemetry = telemetryRecorderFor(sink);
  }

  /**
   * `POST /api/v1/plans`: creates the caller's private draft.
   *
   * The body carries the schedule and an optional group; the owner always comes
   * from the session.
   */
  @Post()
  async createDraft(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    const userId = (request as Request & { user: { userId: string } }).user
      .userId;

    let input;

    try {
      input = parseCreatePlanBody(body);
    } catch (error) {
      if (error instanceof PlanDraftRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    const draft = await this.planDrafts.create(userId, input);

    response
      .status(201)
      .set({ ETag: draft.etag, Location: `/api/v1/plans/${draft.planId}` });

    return draft;
  }

  /** `GET /api/v1/plans/:planId`: the draft with its ETag for an authorized caller. */
  @Get(':planId')
  async getDraft(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('planId') planId: string,
  ) {
    const userId = (request as Request & { user: { userId: string } }).user
      .userId;

    const draft = await this.planDrafts.get(userId, planId);

    // The strong ETag of the revision is this endpoint's own header: without
    // it Express would answer with a weak hash of the body, which If-Match
    // must reject.
    response.setHeader('ETag', draft.etag);

    return draft;
  }

  /**
   * `PATCH /api/v1/plans/:planId`: replaces the schedule with a new revision.
   *
   * This is the backend of both confirmations. `If-Match` is mandatory, so an
   * edit never silently overwrites a newer revision the user has not seen.
   */
  @Patch(':planId')
  async updateDraft(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('planId') planId: string,
    @Body() body: unknown,
  ) {
    const userId = (request as Request & { user: { userId: string } }).user
      .userId;

    const ifMatch = request.headers['if-match'];

    if (ifMatch === undefined) {
      throw new ProblemDetailsException({
        status: 428,
        type: 'precondition-required',
        code: 'PRECONDITION_REQUIRED',
        title: 'Precondition Required',
        detail: 'The If-Match header is required.',
      });
    }

    if (typeof ifMatch !== 'string' || !isStrongEtag(ifMatch)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-if-match',
        code: 'INVALID_IF_MATCH',
        title: 'Bad Request',
        detail: 'If-Match must contain exactly one supported strong ETag.',
      });
    }

    let input;

    try {
      input = parseUpdatePlanBody(body);
    } catch (error) {
      if (error instanceof PlanDraftRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    const draft = await this.planDrafts.update(userId, planId, ifMatch, input);

    response.setHeader('ETag', draft.etag);

    return draft;
  }

  /** `GET /api/v1/plans/:planId/editors`: the owner's grant list. */
  @Get(':planId/editors')
  async listEditors(@Req() request: Request, @Param('planId') planId: string) {
    return this.planDrafts.listEditors(callerId(request), planId);
  }

  /** `POST /api/v1/plans/:planId/editors`: grant one eligible member access. */
  @Post(':planId/editors')
  async grantEditor(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('planId') planId: string,
    @Body() body: unknown,
  ) {
    let input;

    try {
      input = parsePlanEditorBody(body);
    } catch (error) {
      if (error instanceof PlanEditorRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    const granted = await this.planDrafts.grantEditor(
      callerId(request),
      planId,
      input.userId,
    );

    const representation = granted
      ? grantCreated(granted)
      : {
          planId,
          userId: input.userId,
        };

    if (granted) {
      response
        .status(201)
        .set(
          'Location',
          `/api/v1/plans/${planId}/editors/${encodeURIComponent(input.userId)}`,
        );
    }

    return representation;
  }

  /** `DELETE /api/v1/plans/:planId/editors/:userId`: revoke one grant. */
  @Delete(':planId/editors/:userId')
  @HttpCode(204)
  async revokeEditor(
    @Req() request: Request,
    @Param('planId') planId: string,
    @Param('userId') userId: string,
  ): Promise<void> {
    if (!isPlanEditorId(userId)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-editor-id',
        code: 'INVALID_EDITOR_ID',
        title: 'Bad Request',
        detail: 'userId must be a valid UUID.',
        extensions: { field: 'userId' },
      });
    }

    await this.planDrafts.revokeEditor(callerId(request), planId, userId);
  }

  private validateRequest(
    planId: string,
    request: RawBodyRequest<Request>,
  ): void {
    // 1. Validate UUID
    if (!isPlanId(planId)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-plan-id',
        code: 'INVALID_PLAN_ID',
        title: 'Bad Request',
        detail: 'The planId must be a valid UUID.',
      });
    }

    // 2. Validate Content-Type
    const contentType = request.headers['content-type']
      ?.split(';')[0]
      .trim()
      .toLowerCase();

    if (contentType !== 'application/json') {
      throw new ProblemDetailsException({
        status: 415,
        type: 'unsupported-media-type',
        code: 'UNSUPPORTED_MEDIA_TYPE',
        title: 'Unsupported Media Type',
        detail: 'Content-Type must be application/json.',
      });
    }

    // 3. Validate empty request body
    const rawBody = request.rawBody;

    if (rawBody && rawBody.length > 0) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-request-body',
        code: 'INVALID_REQUEST_BODY',
        title: 'Bad Request',
        detail: 'The request body must be empty.',
      });
    }

    // 4. Validate Idempotency-Key
    const idempotencyKey = request.headers['idempotency-key'];

    if (
      typeof idempotencyKey !== 'string' ||
      !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey)
    ) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-idempotency-key',
        code: 'INVALID_IDEMPOTENCY_KEY',
        title: 'Bad Request',
        detail:
          'Idempotency-Key must contain 1 to 128 printable ASCII characters.',
      });
    }

    // 5. Validate If-Match
    const ifMatch = request.headers['if-match'];

    if (ifMatch === undefined) {
      throw new ProblemDetailsException({
        status: 428,
        type: 'precondition-required',
        code: 'PRECONDITION_REQUIRED',
        title: 'Precondition Required',
        detail: 'The If-Match header is required.',
      });
    }

    if (typeof ifMatch !== 'string' || !isStrongEtag(ifMatch)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-if-match',
        code: 'INVALID_IF_MATCH',
        title: 'Bad Request',
        detail: 'If-Match must contain exactly one supported strong ETag.',
      });
    }
  }

  private storeProblemResponse(
    exception: ProblemDetailsException,
    instance: string,
    idempotencyScope: string,
    fingerprint: string,
    response: Response,
  ): Record<string, unknown> {
    const problem = createProblemDetailsResponse(exception, instance);

    this.store.idempotencyRecords.set(idempotencyScope, {
      state: 'completed',
      fingerprint,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      response: {
        statusCode: problem.statusCode,
        body: problem.body,
        headers: problem.headers,
      },
    });

    for (const [name, value] of Object.entries(problem.headers)) {
      response.setHeader(name, value);
    }

    response.status(problem.statusCode).type('application/problem+json');

    return problem.body;
  }

  @Post(':planId/save')
  async savePlan(
    @Param('planId') planId: string,
    @Req() request: RawBodyRequest<Request>,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.validateRequest(planId, request);

    const userId = (
      request as Request & {
        user: { userId: string };
      }
    ).user.userId;

    const idempotencyKey = request.headers['idempotency-key'] as string;
    const ifMatch = request.headers['if-match'] as string;

    const endpoint = `POST:/api/v1/plans/${planId}/save`;

    const idempotencyScope = JSON.stringify([userId, endpoint, idempotencyKey]);

    const fingerprint = JSON.stringify({
      method: 'POST',
      path: `/api/v1/plans/${planId}/save`,
      ifMatch,
    });

    const existingRecord = this.store.idempotencyRecords.get(idempotencyScope);

    // A key reused with a different request must be rejected
    // before checking the plan's current authorization state.
    if (
      existingRecord &&
      existingRecord.expiresAt > Date.now() &&
      existingRecord.fingerprint !== fingerprint
    ) {
      throw new ProblemDetailsException({
        status: 409,
        type: 'idempotency-key-reused',
        code: 'IDEMPOTENCY_KEY_REUSED',
        title: 'Conflict',
        detail:
          'The Idempotency-Key has already been used for a different request.',
      });
    }

    const plan = await this.planRepository.findById(planId);

    // 1. Plan must exist.
    if (!plan) {
      throw new ProblemDetailsException({
        status: 404,
        type: 'plan-not-found',
        code: 'PLAN_NOT_FOUND',
        title: 'Not Found',
        detail: 'The requested plan was not found.',
      });
    }

    // 2. Only the plan owner may publish it.
    // Check ownership before revealing any plan state.
    if (plan.ownerId !== userId) {
      throw new ProblemDetailsException({
        status: 404,
        type: 'plan-not-found',
        code: 'PLAN_NOT_FOUND',
        title: 'Not Found',
        detail: 'The requested plan was not found.',
      });
    }

    // 3. An existing plan must have a valid group association. A group that is
    // gone is a lifecycle conflict (409), not a hidden resource: the contract
    // requires plan-state-conflict for a plan without a valid group.
    const group =
      plan.groupId === null
        ? null
        : await this.groupRepository.findById(plan.groupId);

    if (plan.groupId === null || group === null) {
      throw new ProblemDetailsException({
        status: 409,
        type: 'plan-state-conflict',
        code: 'PLAN_STATE_CONFLICT',
        title: 'Conflict',
        detail: 'The plan does not have a valid group association.',
        extensions: { state: 'GROUP_NOT_FOUND' },
      });
    }

    // 4. The owner must still be an active member of the group.
    const membership = await this.groupMemberRepository.findByGroupAndUser(
      plan.groupId,
      userId,
    );

    if (!membership || membership.status !== 'active') {
      throw new ProblemDetailsException({
        status: 404,
        type: 'plan-not-found',
        code: 'PLAN_NOT_FOUND',
        title: 'Not Found',
        detail: 'The requested plan was not found.',
      });
    }

    // Idempotency replay is allowed only after current authorization succeeds.
    // Re-read the record after authorization because another request
    // may have reserved this key while the current request was awaiting I/O.
    const currentRecord = this.store.idempotencyRecords.get(idempotencyScope);

    if (currentRecord) {
      if (currentRecord.expiresAt <= Date.now()) {
        this.store.idempotencyRecords.delete(idempotencyScope);
      } else {
        // Re-check key reuse against the latest record.
        if (currentRecord.fingerprint !== fingerprint) {
          throw new ProblemDetailsException({
            status: 409,
            type: 'idempotency-key-reused',
            code: 'IDEMPOTENCY_KEY_REUSED',
            title: 'Conflict',
            detail:
              'The Idempotency-Key has already been used for a different request.',
          });
        }

        if (currentRecord.state === 'in-progress') {
          throw new ProblemDetailsException({
            status: 409,
            type: 'idempotency-request-in-progress',
            code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
            title: 'Conflict',
            detail: 'A request with this Idempotency-Key is still processing.',
            headers: {
              'Retry-After': '1',
            },
          });
        }

        const isStoredError = currentRecord.response.statusCode >= 400;

        response
          .status(isStoredError ? currentRecord.response.statusCode : 200)
          .set({
            ...currentRecord.response.headers,
            'Idempotency-Replayed': 'true',
          });

        if (isStoredError) {
          response.type('application/problem+json');
        }

        return currentRecord.response.body;
      }
    }

    // Reserve the key before starting revision lookup and publication work.
    // No await should be placed between the re-read above and this write.
    this.store.idempotencyRecords.set(idempotencyScope, {
      state: 'in-progress',
      fingerprint,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    });

    try {
      const revision = await this.planRevisionRepository.findByEtag(
        planId,
        ifMatch,
      );

      // Check whether this exact revision has already been published.
      if (revision) {
        const existingPublication =
          await this.publicationRepository.findByPlanAndRevision(
            planId,
            revision.id,
          );

        if (existingPublication) {
          const location =
            `/api/v1/groups/${existingPublication.groupId}` +
            `/publications/${existingPublication.id}`;

          // No new idempotency record is needed for an existing publication.
          // Remove the reservation created for this request.
          this.store.idempotencyRecords.delete(idempotencyScope);

          response.status(200).set({
            Location: location,
          });

          return existingPublication.responseBody;
        }
      }

      // A revision that has not been published must be current.
      if (
        !revision ||
        revision.id !== plan.currentRevisionId ||
        revision.revisionNumber !== plan.currentRevisionNumber
      ) {
        const currentRevision = await this.planRevisionRepository.findById(
          plan.currentRevisionId,
        );

        throw new ProblemDetailsException({
          status: 412,
          type: 'plan-revision-conflict',
          code: 'PLAN_REVISION_CONFLICT',
          title: 'Precondition Failed',
          detail: 'The plan has changed since the supplied revision.',
          headers: currentRevision ? { ETag: currentRevision.etag } : {},
        });
      }

      // Persist deterministic lifecycle conflicts for idempotent replay.
      const group = await this.groupRepository.findById(plan.groupId);

      if (!group || plan.status === 'archived' || plan.status === 'deleted') {
        return this.storeProblemResponse(
          new ProblemDetailsException({
            status: 409,
            type: 'plan-state-conflict',
            code: 'PLAN_STATE_CONFLICT',
            title: 'Conflict',
            detail: 'The plan is not in a state that allows publishing.',
            extensions: {
              state:
                plan.status === 'archived'
                  ? 'PLAN_ARCHIVED'
                  : plan.status === 'deleted'
                    ? 'PLAN_DELETED'
                    : 'GROUP_NOT_FOUND',
            },
          }),
          request.path,
          idempotencyScope,
          fingerprint,
          response,
        );
      }

      // Confirmation 1 happens through PATCH, which always creates a new
      // revision. A revision that no PATCH has ever produced is the agent's
      // untouched draft: the owner has not confirmed any place yet.
      if (revision.revisionNumber < 2) {
        throw new ProblemDetailsException({
          status: 409,
          type: 'places-not-confirmed',
          code: 'PLACES_NOT_CONFIRMED',
          title: 'Conflict',
          detail:
            'The places of this draft must be confirmed before it can be saved.',
          extensions: { state: 'PLACES_NOT_CONFIRMED' },
        });
      }

      // Validate the exact revision identified by If-Match.
      //
      // The trip context is the plan's own persisted request intent, so V2
      // (requested window) and V3 (first leg from the starting point) judge
      // the revision against the trip it was made for. V5 is anchored on the
      // date of this Save instead: that is the forecast that exists now.
      // It is *not* authorization: the owner, the membership and the budget
      // were re-read from the database above, and are read again below.
      const validationResult = await this.planValidator.validate(
        revision.content,
        {
          planId,
          revisionId: revision.id,
          revisionNumber: revision.revisionNumber,
          asOf: vietnamDateOf(this.clock.now().toISOString())!,
          ...(plan.trip === null || plan.trip === undefined
            ? {}
            : {
                startingPoint: plan.trip.startingPoint,
                hoursFrom: plan.trip.hoursFrom,
                hoursTo: plan.trip.hoursTo,
                tripDate: plan.trip.date,
              }),
        },
      );

      if (validationResult.validation.status === 'failed') {
        const isBudgetExceeded = validationResult.validation.violations.some(
          (violation) =>
            violation.code === 'BUDGET_EXCEEDED' ||
            violation.code === 'GROUP_BUDGET_EXCEEDED',
        );

        if (isBudgetExceeded) {
          const budget = validationResult.budget;

          if (!budget) {
            throw new Error(
              'Budget result is missing for a budget validation failure.',
            );
          }

          return this.storeProblemResponse(
            new ProblemDetailsException({
              status: 422,
              type: 'budget-exceeded',
              code: 'BUDGET_EXCEEDED',
              title: 'Budget Exceeded',
              detail: 'The plan exceeds the applicable budget or spending cap.',
              extensions: {
                planId,
                planRevision: revision.revisionNumber,
                violations: validationResult.validation.violations.map(
                  ({ code, path, message }) => ({
                    code,
                    path,
                    message,
                  }),
                ),
                cost: {
                  currency: budget.currency,
                  groupTotal: budget.groupTotal,
                  groupBudget: budget.groupBudget,
                  lowestMemberSpendingCap: budget.lowestMemberSpendingCap,
                  withinGroupBudget: budget.withinGroupBudget,
                  withinMemberCaps: budget.withinMemberCaps,
                  passed: budget.passed,
                },
              },
            }),
            request.path,
            idempotencyScope,
            fingerprint,
            response,
          );
        }

        return this.storeProblemResponse(
          new ProblemDetailsException({
            status: 422,
            type: 'plan-validation-failed',
            code: 'PLAN_VALIDATION_FAILED',
            title: 'Plan Validation Failed',
            detail:
              'The current plan revision has one or more validator violations.',
            extensions: {
              planId,
              planRevision: revision.revisionNumber,
              violations: validationResult.validation.violations,
            },
          }),
          request.path,
          idempotencyScope,
          fingerprint,
          response,
        );
      }

      // 11. Re-check authorization and revision state before committing.
      const latestPlan = await this.planRepository.findById(planId);

      if (!latestPlan || latestPlan.ownerId !== userId) {
        throw new ProblemDetailsException({
          status: 404,
          type: 'plan-not-found',
          code: 'PLAN_NOT_FOUND',
          title: 'Not Found',
          detail: 'The requested plan was not found.',
        });
      }

      if (latestPlan.groupId === null) {
        return this.storeProblemResponse(
          new ProblemDetailsException({
            status: 409,
            type: 'plan-state-conflict',
            code: 'PLAN_STATE_CONFLICT',
            title: 'Conflict',
            detail: 'The plan is no longer associated with a group.',
          }),
          request.path,
          idempotencyScope,
          fingerprint,
          response,
        );
      }

      const latestMembership =
        await this.groupMemberRepository.findByGroupAndUser(
          latestPlan.groupId,
          userId,
        );

      if (!latestMembership || latestMembership.status !== 'active') {
        throw new ProblemDetailsException({
          status: 404,
          type: 'plan-not-found',
          code: 'PLAN_NOT_FOUND',
          title: 'Not Found',
          detail: 'The requested plan was not found.',
        });
      }

      // Lifecycle changes after validation are state conflicts, not revision conflicts.
      if (latestPlan.status === 'archived' || latestPlan.status === 'deleted') {
        return this.storeProblemResponse(
          new ProblemDetailsException({
            status: 409,
            type: 'plan-state-conflict',
            code: 'PLAN_STATE_CONFLICT',
            title: 'Conflict',
            detail: 'The plan is not in a state that allows publishing.',
            extensions: {
              state:
                latestPlan.status === 'archived'
                  ? 'PLAN_ARCHIVED'
                  : 'PLAN_DELETED',
            },
          }),
          request.path,
          idempotencyScope,
          fingerprint,
          response,
        );
      }

      // Revision or group association changes after validation are precondition conflicts.
      if (
        latestPlan.groupId !== plan.groupId ||
        latestPlan.currentRevisionId !== revision.id ||
        latestPlan.currentRevisionNumber !== revision.revisionNumber
      ) {
        const currentRevision = await this.planRevisionRepository.findById(
          latestPlan.currentRevisionId,
        );

        throw new ProblemDetailsException({
          status: 412,
          type: 'plan-revision-conflict',
          code: 'PLAN_REVISION_CONFLICT',
          title: 'Precondition Failed',
          detail: 'The plan has changed since the supplied revision.',
          headers: currentRevision ? { ETag: currentRevision.etag } : {},
        });
      }

      // 12. A successful validation must include a computed budget result.
      const budget = validationResult.budget;

      if (!budget) {
        throw new Error(
          'Budget result is missing for a successful plan validation.',
        );
      }

      // 13. Create the immutable publication representation.
      const publicationId = randomUUID();
      const publishedAt = new Date();

      const location = `/api/v1/groups/${plan.groupId}/publications/${publicationId}`;

      const etag = `"publication-${publicationId.slice(0, 8)}"`;

      const responseBody = {
        publicationId,
        planId,
        groupId: plan.groupId,
        planRevision: revision.revisionNumber,
        status: 'published' as const,
        publishedAt: publishedAt.toISOString(),
        validator: {
          status: 'passed' as const,
          validatedRevision: validationResult.validation.validatedRevision,
          validatedAt: validationResult.validation.validatedAt.toISOString(),
          violations: validationResult.validation.violations.map(
            ({ code, path, message }) => ({
              code,
              path,
              message,
            }),
          ),
          warnings: validationResult.validation.warnings.map((warning) => ({
            ...warning,
          })),
          weather:
            validationResult.validation.weather === null
              ? null
              : {
                  ...validationResult.validation.weather,
                  days: validationResult.validation.weather.days.map((day) => ({
                    ...day,
                  })),
                },
        },
        cost: {
          currency: budget.currency,
          groupTotal: budget.groupTotal,
          groupBudget: budget.groupBudget,
          lowestMemberSpendingCap: budget.lowestMemberSpendingCap,
          memberSpending: budget.memberSpending.map(
            ({ memberId, amount, withinCap }) => ({
              memberId,
              amount,
              withinCap,
            }),
          ),
          withinGroupBudget: budget.withinGroupBudget,
          withinMemberCaps: budget.withinMemberCaps,
        },
        links: {
          self: location,
          plan: `/api/v1/plans/${planId}`,
        },
      };

      const publication = {
        id: publicationId,
        planId,
        groupId: plan.groupId,
        revisionId: revision.id,
        publishedBy: userId,
        snapshot: structuredClone(revision.content),
        publishedAt,
        responseBody,
      };

      await this.publicationRepository.create(publication);

      // 14. Store the original response for idempotent replay.
      const headers = {
        Location: location,
        ETag: etag,
      };

      this.store.idempotencyRecords.set(idempotencyScope, {
        state: 'completed',
        fingerprint,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        response: {
          statusCode: 201,
          body: responseBody,
          headers,
        },
      });

      // 15. Return the first successful publication.
      response.status(201).set(headers);

      // The measured request completed: this is the only place a
      // `plan.saved` is written, so a rejected, conflicted, stale or
      // replayed Save can never look like a completion. The identity comes
      // from the stored plan, never from the request, and the event is
      // dropped by the catalog when the draft carries no request id.
      if (latestPlan.requestId !== undefined && latestPlan.requestId !== null) {
        this.telemetry.emit('plan.saved', {
          requestId: latestPlan.requestId,
          ...(latestPlan.mode === undefined || latestPlan.mode === null
            ? {}
            : { mode: latestPlan.mode }),
          planId,
        });
      }

      return responseBody;
    } catch (error) {
      const currentRecord = this.store.idempotencyRecords.get(idempotencyScope);

      // Remove only this request's unfinished reservation.
      // Completed success/error records must remain available for replay.
      if (
        currentRecord?.state === 'in-progress' &&
        currentRecord.fingerprint === fingerprint
      ) {
        this.store.idempotencyRecords.delete(idempotencyScope);
      }

      // Thrown, not stored: the same key may be retried once it recovers.
      if (error instanceof WeatherProviderError) {
        throw new ProblemDetailsException({
          status: 503,
          type: 'weather-provider-unavailable',
          code: 'WEATHER_PROVIDER_UNAVAILABLE',
          title: 'Service Unavailable',
          detail:
            'The weather forecast is temporarily unavailable, so the plan was not saved. Retry with the same Idempotency-Key.',
        });
      }

      throw error;
    }
  }
}
