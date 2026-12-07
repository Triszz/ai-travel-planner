import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { InvitesService } from './invites.service.js';

@Controller('groups/:groupId/invites')
@UseGuards(AuthenticationGuard)
export class GroupInvitesController {
  constructor(
    @Inject(InvitesService) private readonly invitesService: InvitesService,
  ) {}

  @Post()
  create(
    @Req() _request: AuthenticatedRequest,
    @Param('groupId') _groupId: string,
    @Body() _body: unknown,
  ) {
    void this.invitesService;
    throw new Error('not implemented');
  }

  @Delete(':inviteId')
  @HttpCode(204)
  async revoke(
    @Req() _request: AuthenticatedRequest,
    @Param('groupId') _groupId: string,
    @Param('inviteId') _inviteId: string,
  ): Promise<void> {
    void this.invitesService;
    throw new Error('not implemented');
  }
}

@Controller('invites')
@UseGuards(AuthenticationGuard)
export class AcceptInviteController {
  constructor(
    @Inject(InvitesService) private readonly invitesService: InvitesService,
  ) {}

  @Post(':token/accept')
  @HttpCode(200)
  accept(
    @Req() _request: AuthenticatedRequest,
    @Param('token') _token: string,
    @Body() _body: unknown,
  ) {
    void this.invitesService;
    throw new Error('not implemented');
  }
}
