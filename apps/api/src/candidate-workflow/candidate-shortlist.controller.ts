import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { CandidateShortlistService } from './candidate-shortlist.service.js';

function userIdOf(request: Request): string {
  return (request as Request & { user: { userId: string } }).user.userId;
}

/// Owner-only shortlist read, edit and Confirmation 1. Shortlists are created
/// by candidate collection, never from client-supplied candidates.
@Controller('planning-runs')
@UseGuards(AuthenticationGuard)
export class CandidateShortlistController {
  constructor(private readonly service: CandidateShortlistService) {}

  @Get(':runId/shortlist')
  async get(
    @Req() request: Request,
    @Param('runId') runId: string,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.service.get(userIdOf(request), runId);
    response.status(200).set('ETag', result.etag).json(result.body);
  }

  @Patch(':runId/shortlist')
  async patch(
    @Req() request: Request,
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.service.patch(
      userIdOf(request),
      runId,
      request.headers['if-match'],
      body,
    );
    response.status(200).set('ETag', result.etag).json(result.body);
  }

  @Post(':runId/shortlist/confirm')
  async confirm(
    @Req() request: Request,
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.service.confirm(
      userIdOf(request),
      runId,
      request.headers['if-match'],
      request.headers['idempotency-key'],
      body,
    );
    if (result.replayed) response.set('Idempotency-Replayed', 'true');
    response.status(result.status).set('ETag', result.etag).json(result.body);
  }
}
