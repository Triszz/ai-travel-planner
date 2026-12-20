import {
  Controller,
  Delete,
  Get,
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
import { SavedPlacesService } from './saved-places.service.js';

/**
 * `GET /me/places`, `PUT /me/places/:placeId`, `DELETE /me/places/:placeId`.
 *
 * The member is whoever the verified token says: there is no user id in the
 * path or the body, so another member's list is unreachable here by design
 * rather than by a check that could be forgotten.
 *
 * `PUT` rather than `POST` because the operation is idempotent: saving the
 * same place twice leaves one entry, not two.
 */
@Controller('me/places')
@UseGuards(AuthenticationGuard)
export class SavedPlacesController {
  constructor(
    @Inject(SavedPlacesService)
    private readonly savedPlaces: SavedPlacesService,
  ) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest) {
    return this.savedPlaces.list(callerId(request));
  }

  @Get(':placeId')
  async isSaved(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.savedPlaces.isSaved(callerId(request), placeId);
  }

  @Put(':placeId')
  async save(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.savedPlaces.save(callerId(request), placeId);
  }

  @Delete(':placeId')
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('placeId') placeId: string,
  ) {
    return this.savedPlaces.remove(callerId(request), placeId);
  }
}
