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
import { GroupsService } from './groups.service.js';

@Controller('groups')
@UseGuards(AuthenticationGuard)
export class GroupsController {
  constructor(
    @Inject(GroupsService) private readonly groupsService: GroupsService,
  ) {}

  @Post()
  create(@Req() _request: AuthenticatedRequest, @Body() _body: unknown) {
    void this.groupsService;
    throw new Error('not implemented');
  }

  @Get(':groupId')
  get(
    @Req() _request: AuthenticatedRequest,
    @Param('groupId') _groupId: string,
  ) {
    void this.groupsService;
    throw new Error('not implemented');
  }

  @Patch(':groupId')
  update(
    @Req() _request: AuthenticatedRequest,
    @Param('groupId') _groupId: string,
    @Body() _body: unknown,
  ) {
    void this.groupsService;
    throw new Error('not implemented');
  }

  @Post(':groupId/leave')
  @HttpCode(204)
  async leave(
    @Req() _request: AuthenticatedRequest,
    @Param('groupId') _groupId: string,
    @Body() _body: unknown,
  ): Promise<void> {
    void this.groupsService;
    throw new Error('not implemented');
  }
}
