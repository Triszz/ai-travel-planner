import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { PlacesService } from '../places/places.service.js';
import type { SavedPlaceList } from './domain/saved-place.js';
import type { SavedPlaceRepository } from './saved-place.repository.js';

/**
 * The longest place id the dataset can produce.
 *
 * A bound is needed because the id reaches a SQL parameter: an id of a
 * megabyte is not a plausible place, and refusing it early keeps the
 * distinction between "malformed" (400) and "well formed but unknown" (404)
 * meaningful.
 */
const MAX_PLACE_ID_LENGTH = 64;

function isWellFormedPlaceId(placeId: string): boolean {
  return (
    typeof placeId === 'string' &&
    placeId.trim() !== '' &&
    placeId.length <= MAX_PLACE_ID_LENGTH
  );
}

function invalidPlaceId(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 400,
    type: 'invalid-place-id',
    code: 'INVALID_PLACE_ID',
    title: 'Bad Request',
    detail: 'The place id must be a non-empty id of the place dataset.',
  });
}

function placeNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'place-not-found',
    code: 'PLACE_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested place was not found.',
  });
}

export interface SavedPlacesDependencies {
  readonly savedPlaces: SavedPlaceRepository;
  readonly places: PlacesService;
}

/**
 * The want-to-go list of the signed-in member.
 *
 * Every method takes the member from the caller, which the controller reads
 * from the verified token. No method accepts a member id from input, so there
 * is no path by which one member can read or change another's list.
 *
 * A saved place is an intention. A visit (check-in) is a different fact and is
 * not recorded here.
 */
export class SavedPlacesService {
  constructor(private readonly dependencies: SavedPlacesDependencies) {}

  async list(userId: string): Promise<SavedPlaceList> {
    const items = await this.dependencies.savedPlaces.list(userId);

    return { items, total: items.length };
  }

  /** Whether one place is on the member's list, for the detail page. */
  async isSaved(userId: string, placeId: string): Promise<boolean> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    return this.dependencies.savedPlaces.has(userId, placeId);
  }

  /**
   * Adds a place to the member's list.
   *
   * The place must exist in the dataset: an entry pointing at nothing would
   * render as a broken row, and the foreign key would refuse it anyway, so it
   * is refused here with a clear `404` rather than a database error.
   *
   * Saving twice is not an error: the list is returned as it now stands.
   */
  async save(userId: string, placeId: string): Promise<SavedPlaceList> {
    const id = await this.requirePlace(placeId);

    await this.dependencies.savedPlaces.save(userId, id);

    return this.list(userId);
  }

  /** Removes a place. Removing one that is not there is not an error. */
  async remove(userId: string, placeId: string): Promise<SavedPlaceList> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    await this.dependencies.savedPlaces.remove(userId, placeId);

    return this.list(userId);
  }

  /** The id of an existing place, or the matching problem. */
  private async requirePlace(placeId: string): Promise<string> {
    if (!isWellFormedPlaceId(placeId)) {
      throw invalidPlaceId();
    }

    if ((await this.dependencies.places.findById(placeId)) === null) {
      throw placeNotFound();
    }

    return placeId;
  }
}
