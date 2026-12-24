import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PlacesModule } from '../places/places.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PlacesService } from '../places/places.service.js';
import { PrismaSavedPlaceRepository } from './prisma-saved-place.repository.js';
import { SAVED_PLACE_REPOSITORY } from './saved-place.repository.js';
import type { SavedPlaceRepository } from './saved-place.repository.js';
import { SavedPlacesController } from './saved-places.controller.js';
import { SavedPlacesService } from './saved-places.service.js';

/**
 * The "your places" module: the member's want-to-go list.
 *
 * It imports `PlacesModule` to check that a place exists, so the place data
 * keeps one reader instead of a second copy here.
 */
@Module({
  imports: [DatabaseModule, AuthModule, PlacesModule],
  controllers: [SavedPlacesController],
  providers: [
    {
      provide: SAVED_PLACE_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): SavedPlaceRepository =>
        new PrismaSavedPlaceRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: SavedPlacesService,
      useFactory: (savedPlaces: SavedPlaceRepository, places: PlacesService) =>
        new SavedPlacesService({ savedPlaces, places }),
      inject: [SAVED_PLACE_REPOSITORY, PlacesService],
    },
  ],
})
export class SavedPlacesModule {}
