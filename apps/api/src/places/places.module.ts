import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import {
  PLACE_PHOTO_SERVICE,
  PlacePhotoModule,
  PlacePhotoProvider,
} from './places-photos.module.js';
import { PlacesController } from './places.controller.js';
import { PlacesService } from './places.service.js';
import {
  PrismaMenuItemRepository,
  PrismaPlaceRepository,
} from './repositories/prisma-place.repository.js';
import { PrismaClientProvider } from './repositories/prisma-client.js';
import {
  MENU_ITEM_REPOSITORY,
  PLACE_REPOSITORY,
  PRISMA_CLIENT,
} from './repositories/repository.tokens.js';
import type { PlaceRepository } from './repositories/place.repository.js';

/**
 * The places module.
 *
 * The repositories are bound through DI tokens, so the API can be tested with
 * an in-memory repository without touching the database.
 */
@Module({
  imports: [DatabaseModule, PlacePhotoModule],
  controllers: [PlacesController],
  providers: [
    {
      provide: PRISMA_CLIENT,
      useFactory: (provider: PrismaClientProvider) =>
        provider.getClientSource(),
      inject: [PrismaClientProvider],
    },
    {
      provide: PLACE_REPOSITORY,
      useFactory: (provider: PrismaClientProvider) =>
        new PrismaPlaceRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: MENU_ITEM_REPOSITORY,
      useFactory: (provider: PrismaClientProvider) =>
        new PrismaMenuItemRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: PlacesService,
      useFactory: (placeRepository: PlaceRepository) =>
        new PlacesService(placeRepository),
      inject: [PLACE_REPOSITORY],
    },
    {
      provide: PLACE_PHOTO_SERVICE,
      useExisting: PlacePhotoProvider,
    },
  ],
  exports: [PlacesService, PLACE_REPOSITORY, MENU_ITEM_REPOSITORY],
})
export class PlacesModule {}
