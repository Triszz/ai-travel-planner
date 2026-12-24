import {
  Body,
  Controller,
  Get,
  Inject,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { callerId } from '../groups/caller-id.js';
import { ProfileService } from './profile.service.js';
import { parseUpdateInterestsBody } from './profile.validation.js';

/**
 * `GET /me/profile` and `PATCH /me/profile`.
 *
 * There is no user id in the path or the body: the member is whoever the
 * verified token says. That is what makes another member's profile
 * unreachable here, rather than an extra check that could be forgotten.
 * Both routes require authentication; the observability routes have their
 * own operator check, and this one has none to make.
 */
@Controller('me/profile')
@UseGuards(AuthenticationGuard)
export class ProfileController {
  constructor(
    @Inject(ProfileService) private readonly profile: ProfileService,
  ) {}

  @Get()
  get(@Req() request: AuthenticatedRequest) {
    return this.profile.get(callerId(request));
  }

  @Patch()
  update(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.profile.update(
      callerId(request),
      parseUpdateInterestsBody(body),
    );
  }
}
