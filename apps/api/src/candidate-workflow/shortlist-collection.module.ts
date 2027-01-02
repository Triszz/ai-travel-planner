import {
  Body,
  Controller,
  Get,
  Module,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import { AgentModule } from '../agent/http/agent.module.js';
import { AuthModule } from '../auth/auth.module.js';
import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { CLOCK, systemClock } from '../common/clock.js';
import { callerId } from '../groups/caller-id.js';
import { GroupsModule } from '../groups/groups.module.js';
import { TelemetryModule } from '../observability/telemetry.module.js';
import { PlacesModule } from '../places/places.module.js';
import { PlanningRunsModule } from '../planning-runs/planning-runs.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { CandidateWorkflowModule } from './candidate-workflow.module.js';
import { ShortlistCollectionService } from './shortlist-collection.service.js';
import { ShortlistScheduleService } from './shortlist-schedule.service.js';

/// `POST /api/v1/planning-runs/shortlists`: one new collection run per call.
@Controller('planning-runs')
@UseGuards(AuthenticationGuard)
export class ShortlistCollectionController {
  constructor(private readonly service: ShortlistCollectionService) {}

  @Post('shortlists')
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.service.create(callerId(request), body);
    response.status(201).set('ETag', result.etag).json(result.body);
  }
}

/// Stage 2 of a confirmed shortlist: generate its schedule, or read it back.
@Controller('planning-runs/:runId/schedule')
@UseGuards(AuthenticationGuard)
export class ShortlistScheduleController {
  constructor(private readonly service: ShortlistScheduleService) {}

  @Post()
  async generate(
    @Req() request: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const { body: view, replayed } = await this.service.generate(
      callerId(request),
      runId,
      request.headers['idempotency-key'],
      body,
    );
    if (replayed) response.set('Idempotency-Replayed', 'true');
    response
      .status(201)
      .set('ETag', view.etag)
      .set('Location', `/api/v1/plans/${view.planId}`)
      .json(view);
  }

  @Get()
  async get(
    @Req() request: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Res() response: Response,
  ): Promise<void> {
    const view = await this.service.get(callerId(request), runId);
    response.status(200).set('ETag', view.etag).json(view);
  }
}

/// Separate from `CandidateWorkflowModule`, which `AgentModule` imports: this
/// one depends on both, so neither has to depend on the other in a cycle.
@Module({
  imports: [
    AuthModule,
    AgentModule,
    CandidateWorkflowModule,
    GroupsModule,
    PlacesModule,
    PlanningRunsModule,
    PlansModule,
    TelemetryModule,
  ],
  controllers: [ShortlistCollectionController, ShortlistScheduleController],
  providers: [
    { provide: CLOCK, useValue: systemClock },
    ShortlistCollectionService,
    ShortlistScheduleService,
  ],
})
export class ShortlistCollectionModule {}
