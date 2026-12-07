import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { InvalidAccessTokenError } from '../auth/invalid-access-token.error.js';
import { GroupsService } from './groups.service.js';
import { isEmptyBody, parseCreateGroupBody } from './groups.validation.js';

/** The caller always comes from the verified token, never from the request. */
function callerId(request: AuthenticatedRequest): string {
  const userId = request.user?.userId;

  if (!userId) {
    throw new InvalidAccessTokenError();
  }

  return userId;
}

@Controller('groups')
@UseGuards(AuthenticationGuard)
export class GroupsController {
  constructor(
    @Inject(GroupsService) private readonly groupsService: GroupsService,
  ) {}

  @Post()
  create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.groupsService.create(
      callerId(request),
      parseCreateGroupBody(body),
    );
  }

  @Get(':groupId')
  get(@Req() request: AuthenticatedRequest, @Param('groupId') groupId: string) {
    return this.groupsService.get(callerId(request), groupId);
  }

  @Patch(':groupId')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.groupsService.updateTotal(callerId(request), groupId, body);
  }

  @Post(':groupId/leave')
  @HttpCode(204)
  async leave(
    @Req() request: AuthenticatedRequest,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.groupsService.leave(callerId(request), groupId, {
      hasBody: !isEmptyBody(body),
    });
  }
}
