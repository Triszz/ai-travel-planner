import { Injectable, Module } from '@nestjs/common';

import {
  findPhotoDatasetPath,
  loadPlacePhotoIndex,
} from './domain/place-photo-index.js';
import type { PlacePhoto } from './domain/place-photo.js';
import { PlacePhotoService } from './places-photos.service.js';

/** DI token for the place-photo decorator. */
export const PLACE_PHOTO_SERVICE = Symbol('PLACE_PHOTO_SERVICE');

/**
 * Lazily loads the photo metadata index from documented collection data.
 *
 * A missing or unreadable dataset yields an empty index: the API then honestly
 * returns no photos rather than inventing image URLs.
 */
@Injectable()
export class PlacePhotoProvider {
  private service: PlacePhotoService | null = null;

  async get(): Promise<PlacePhotoService> {
    if (this.service === null) {
      let index: ReadonlyMap<string, readonly PlacePhoto[]> = new Map();

      try {
        index = await loadPlacePhotoIndex(
          findPhotoDatasetPath(import.meta.dirname),
        );
      } catch {
        // No trustworthy photo source is available in this deployment.
      }

      this.service = new PlacePhotoService(index);
    }

    return this.service;
  }
}

@Module({
  providers: [PlacePhotoProvider],
  exports: [PlacePhotoProvider],
})
export class PlacePhotoModule {}
