import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../../auth/authentication.guard.js';
import { callerId } from '../../groups/caller-id.js';
import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import {
  parsePlanningRunBody,
  PlanningRunRequestError,
} from './planning-run.request.js';
import { PlanningRunService } from './planning-run.service.js';

/**
 * `POST /api/v1/planning-runs`: starts one private agent run.
 *
 * The caller is always the verified token's user. The body cannot name a user
 * or override the session, and the response is a private draft that is stored
 * nowhere and returned to nobody else.
 */
@Controller('planning-runs')
@UseGuards(AuthenticationGuard)
export class PlanningRunsController {
  constructor(private readonly service: PlanningRunService) {}

  @Post()
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const userId = callerId(request);

    let input;

    try {
      input = parsePlanningRunBody(body);
    } catch (error) {
      if (error instanceof PlanningRunRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    return this.service.run(userId, input);
  }
}
