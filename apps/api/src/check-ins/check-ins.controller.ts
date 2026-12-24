import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { callerId } from '../groups/caller-id.js';
import { CheckInsService } from './check-ins.service.js';

/**
 * `GET /me/check-ins`, `PUT /me/check-ins/:placeId`,
 * `DELETE /me/check-ins/:placeId`, `GET /me/check-ins/map`,
 * `GET /me/reviews`, `PUT /me/reviews/:placeId`, `DELETE /me/reviews/:placeId`,
 * and the per-place `GET /places/:placeId/review-eligibility`.
 *
 * The member is whoever the verified token says: there is no user id in the
 * path or the body, so another member's visits and reviews are unreachable
 * here by design rather than by a check that could be forgotten.
 *
 * `PUT` rather than `POST` for the writes because they are idempotent: a
 * second check-in leaves one visit, and a second review edits the same row.
 */
@Controller()
@UseGuards(AuthenticationGuard)
export class CheckInsController {
  constructor(
    @Inject(CheckInsService)
    private readonly checkIns: CheckInsService,
  ) {}

  @Get('me/check-ins')
  async list(@Req() request: AuthenticatedRequest) {
    return this.checkIns.list(callerId(request));
  }

  /**
   * The visit map.
   *
   * Declared before `me/check-ins/:placeId` would ever match it: the routes
   * live under different methods, and `map` is a fixed segment, so a place id
   * named `map` cannot shadow it.
   */
  @Get('me/check-ins/map')
  async visitMap(@Req() request: AuthenticatedRequest) {
    return this.checkIns.visitMap(callerId(request));
  }

  @Get('me/check-ins/:placeId')
  async status(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return {
      checkedIn: await this.checkIns.checkInStatus(callerId(request), placeId),
    };
  }

  @Put('me/check-ins/:placeId')
  async checkIn(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.checkIns.checkIn(callerId(request), placeId);
  }

  @Delete('me/check-ins/:placeId')
  async removeCheckIn(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.checkIns.removeCheckIn(callerId(request), placeId);
  }

  @Get('me/reviews')
  async listReviews(@Req() request: AuthenticatedRequest) {
    return this.checkIns.listReviews(callerId(request));
  }

  /**
   * Writes a review.
   *
   * Only the rating is read from the body. A `userId`, a `checkedIn` flag or
   * any other assertion in the same body is ignored, because the member comes
   * from the token and the visit is read from the database.
   */
  @Put('me/reviews/:placeId')
  async review(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
    @Body() body: unknown,
  ) {
    const rating =
      typeof body === 'object' && body !== null && 'rating' in body
        ? (body as { rating: unknown }).rating
        : undefined;

    return this.checkIns.review(callerId(request), placeId, rating);
  }

  @Delete('me/reviews/:placeId')
  async removeReview(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.checkIns.removeReview(callerId(request), placeId);
  }

  /** What the place page shows: checked in, may review, existing review. */
  @Get('places/:placeId/review-eligibility')
  @HttpCode(200)
  async eligibility(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.checkIns.reviewEligibility(callerId(request), placeId);
  }
}
