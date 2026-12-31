import {
  Body,
  Controller,
  Module,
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
import { callerId } from '../groups/caller-id.js';
import { CandidateWorkflowModule } from './candidate-workflow.module.js';
import { ShortlistCollectionService } from './shortlist-collection.service.js';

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

/// Separate from `CandidateWorkflowModule`, which `AgentModule` imports: this
/// one depends on both, so neither has to depend on the other in a cycle.
@Module({
  imports: [AuthModule, AgentModule, CandidateWorkflowModule],
  controllers: [ShortlistCollectionController],
  providers: [ShortlistCollectionService],
})
export class ShortlistCollectionModule {}
