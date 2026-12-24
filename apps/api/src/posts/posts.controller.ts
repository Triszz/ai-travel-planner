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
import { PostsService } from './posts.service.js';

/**
 * Shared post feed and moderation endpoints.
 *
 * Every handler uses the verified JWT caller. The role gates live in the
 * service, so calling a route directly cannot bypass them by sending a role
 * field in the body.
 */
@Controller('posts')
@UseGuards(AuthenticationGuard)
export class PostsController {
  constructor(@Inject(PostsService) private readonly posts: PostsService) {}

  @Get()
  async feed(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.posts.feed(callerId(request), query);
  }

  @HttpPost('moments')
  async createMoment(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.posts.createMoment(callerId(request), body);
  }

  @HttpPost('promotions')
  async createPromotion(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.posts.createPromotional(callerId(request), body);
  }

  @Get('mine')
  async mine(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.posts.mine(callerId(request), query);
  }

  @Get('pending')
  async pending(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.posts.pending(callerId(request), query);
  }

  @Get(':postId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
  ) {
    return this.posts.detail(callerId(request), postId);
  }

  @Delete(':postId')
  async deletePost(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
  ) {
    await this.posts.deletePost(callerId(request), postId);
  }

  @HttpPost(':postId/like')
  @HttpCode(200)
  async like(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
  ) {
    await this.posts.like(callerId(request), postId);

    return { postId, liked: true };
  }

  @Delete(':postId/like')
  async unlike(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
  ) {
    await this.posts.unlike(callerId(request), postId);

    return { postId, liked: false };
  }

  @Get(':postId/comments')
  async comments(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Query() query: unknown,
  ) {
    return this.posts.comments(callerId(request), postId, query);
  }

  @HttpPost(':postId/comments')
  async addComment(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() body: unknown,
  ) {
    return this.posts.addComment(callerId(request), postId, body);
  }

  @Delete(':postId/comments/:commentId')
  async deleteComment(
    @Req() request: AuthenticatedRequest,
    @Param('commentId') commentId: string,
  ) {
    await this.posts.deleteComment(callerId(request), commentId);
  }

  @Put(':postId/decision')
  async decide(
    @Req() request: AuthenticatedRequest,
    @Param('postId') postId: string,
    @Body() body: unknown,
  ) {
    return this.posts.decide(callerId(request), postId, body);
  }
}
