import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PlacesModule } from '../places/places.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PlacesService } from '../places/places.service.js';
import { CheckInsController } from './check-ins.controller.js';
import { CheckInsService } from './check-ins.service.js';
import {
  CHECK_IN_REPOSITORY,
  PLACE_REVIEW_REPOSITORY,
} from './check-in.repository.js';
import type {
  CheckInRepository,
  PlaceReviewRepository,
} from './check-in.repository.js';
import {
  PrismaCheckInRepository,
  PrismaPlaceReviewRepository,
} from './prisma-check-in.repository.js';

/**
 * The "your places" module part 2: visits, the visit map, and reviews.
 *
 * It imports `PlacesModule` to check that a place exists, so the place data
 * keeps one reader instead of a second copy here.
 */
@Module({
  imports: [DatabaseModule, AuthModule, PlacesModule],
  controllers: [CheckInsController],
  providers: [
    {
      provide: CHECK_IN_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): CheckInRepository =>
        new PrismaCheckInRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: PLACE_REVIEW_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlaceReviewRepository =>
        new PrismaPlaceReviewRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: CheckInsService,
      useFactory: (
        checkIns: CheckInRepository,
        reviews: PlaceReviewRepository,
        places: PlacesService,
      ) => new CheckInsService({ checkIns, reviews, places }),
      inject: [CHECK_IN_REPOSITORY, PLACE_REVIEW_REPOSITORY, PlacesService],
    },
  ],
  exports: [CHECK_IN_REPOSITORY, PLACE_REVIEW_REPOSITORY],
})
export class CheckInsModule {}
