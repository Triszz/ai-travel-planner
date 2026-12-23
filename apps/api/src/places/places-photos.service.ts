import type { PlacePhoto } from './domain/place-photo.js';

/**
 * Decorates a place with its trusted photo references.
 *
 * The photo index is read from `data/places.json`, which is documented source
 * data and contains an author, licence and public Commons page for each entry.
 * A place with no verified source simply keeps an empty photo list; no image is
 * invented, stored or proxied by this API.
 */
export class PlacePhotoService {
  constructor(
    private readonly byPlaceId: ReadonlyMap<string, readonly PlacePhoto[]>,
  ) {}

  /** Attaches photos without changing any other field of the place view. */
  attach<T extends { readonly id: string }>(
    place: T,
  ): T & {
    readonly photos: readonly PlacePhoto[];
  } {
    return { ...place, photos: this.byPlaceId.get(place.id) ?? [] };
  }

  attachMany<T extends { readonly id: string }>(
    places: readonly T[],
  ): (T & { readonly photos: readonly PlacePhoto[] })[] {
    return places.map((place) => this.attach(place));
  }
}
