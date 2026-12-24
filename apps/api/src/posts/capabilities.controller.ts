import { Controller, Get, Req, UseGuards } from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { callerId } from '../groups/caller-id.js';
import { PostsService } from './posts.service.js';

/**
 * The signed-in caller's post capabilities.
 *
 * The UI uses this only to decide which forms to render. Every mutation still
 * repeats the role check on the server, so hiding a button is never the
 * authorization mechanism.
 */
@Controller('me/capabilities')
@UseGuards(AuthenticationGuard)
export class CapabilitiesController {
  constructor(private readonly posts: PostsService) {}

  @Get()
  async capabilities(@Req() request: AuthenticatedRequest) {
    return this.posts.capabilities(callerId(request));
  }
}
