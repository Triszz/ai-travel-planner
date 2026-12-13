import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';

import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { PlanDraftService } from './plan-draft.service.js';

/**
 * `GET /api/v1/groups/:groupId/publications`: the schedules a group can see.
 *
 * Only schedules saved through `POST /plans/:planId/save` appear here, and only
 * for the group's current active members. A non-member is answered with the
 * uniform `404 group-not-found`.
 */
@Controller('groups')
@UseGuards(AuthenticationGuard)
export class GroupPublicationsController {
  constructor(private readonly planDrafts: PlanDraftService) {}

  @Get(':groupId/publications')
  list(@Req() request: Request, @Param('groupId') groupId: string) {
    const userId = (request as Request & { user: { userId: string } }).user
      .userId;

    return this.planDrafts.listGroupPublications(userId, groupId);
  }
}
