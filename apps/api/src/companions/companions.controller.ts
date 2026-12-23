import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post as HttpPost,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { callerId } from '../groups/caller-id.js';
import { CompanionsService } from './companions.service.js';

/**
 * Travel Companions endpoints (PA#5 S10).
 *
 * Every route is authenticated, and the member is always the verified token:
 * no route accepts a caller id from the body or the path. The only member id in
 * a path is the *target* of a block or the *subject* of a report, which is
 * checked against the caller in the service (never yourself).
 *
 * The moderation queue reuses the admin role the posts feature already reads
 * from the database; there is no second moderation model.
 */
@Controller('companions')
@UseGuards(AuthenticationGuard)
export class CompanionsController {
  constructor(
    @Inject(CompanionsService) private readonly companions: CompanionsService,
  ) {}

  @Get('me')
  async state(@Req() request: AuthenticatedRequest) {
    return this.companions.state(callerId(request));
  }

  @Put('me/opt-in')
  async optIn(@Req() request: AuthenticatedRequest) {
    return this.companions.optIn(callerId(request));
  }

  @Delete('me/opt-in')
  async optOut(@Req() request: AuthenticatedRequest) {
    return this.companions.optOut(callerId(request));
  }

  @Get('candidates')
  async candidates(
    @Req() request: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    return this.companions.candidates(callerId(request), query);
  }

  @Get('blocks')
  async blocks(@Req() request: AuthenticatedRequest) {
    return this.companions.blocks(callerId(request));
  }

  @Put('blocks/:userId')
  async block(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.companions.block(callerId(request), userId);

    return { userId, blocked: true };
  }

  @Delete('blocks/:userId')
  async unblock(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.companions.unblock(callerId(request), userId);

    return { userId, blocked: false };
  }

  @Get('reports/mine')
  async ownReports(@Req() request: AuthenticatedRequest) {
    return this.companions.ownReports(callerId(request));
  }

  @HttpPost('reports')
  @HttpCode(201)
  async report(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.companions.report(callerId(request), body);
  }

  /** Admin only; the service refuses anyone else. */
  @Get('reports')
  async moderation(
    @Req() request: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    return this.companions.moderationQueue(callerId(request), query);
  }
}
