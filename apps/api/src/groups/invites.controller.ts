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
import { callerId } from './caller-id.js';
import { isEmptyBody } from './groups.validation.js';
import { InvitesService } from './invites.service.js';

@Controller('groups/:groupId/invites')
@UseGuards(AuthenticationGuard)
export class GroupInvitesController {
  constructor(
    @Inject(InvitesService) private readonly invitesService: InvitesService,
  ) {}

  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
  ) {
    return this.invitesService.createInvite(callerId(request), groupId, {
      hasBody: !isEmptyBody(body),
    });
  }

  @Delete(':inviteId')
  @HttpCode(204)
  async revoke(
    @Req() request: AuthenticatedRequest,
    @Param('groupId') groupId: string,
    @Param('inviteId') inviteId: string,
  ): Promise<void> {
    await this.invitesService.revokeInvite(
      callerId(request),
      groupId,
      inviteId,
    );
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
    @Req() request: AuthenticatedRequest,
    @Param('token') token: string,
    @Body() body: unknown,
  ) {
    return this.invitesService.acceptInvite(callerId(request), token, {
      hasBody: !isEmptyBody(body),
    });
  }
}
