import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { PlacePhoto } from './place-photo.js';

/**
 * Photo metadata from the documented collection dataset (`data/places.json`).
 *
 * The deployed `atp-data-export` dataset deliberately has no image fields, and
 * the referenced `images/pNNN_N.jpg` files are not in this repository. Only a
 * Wikimedia Commons `page` is a verifiable public source for the photograph:
 * it names the file, its author and its licence. Other pages in the collection
 * include rights that forbid public reuse, so they are never exposed by this
 * API. No direct image URL is stored: the client resolves the Commons page
 * through Commons' own thumbnail redirect.
 */

const COMMONS_PAGE_PREFIX = 'https://commons.wikimedia.org/wiki/File:';

/** The shape of the photo entries in the collection dataset. */
interface RawPhoto {
  readonly page?: unknown;
  readonly author?: unknown;
  readonly license?: unknown;
  readonly license_url?: unknown;
}

/** Returns the verified Commons photo references of one place, if any. */
export function parseTrustedPhotos(
  entry: Record<string, unknown>,
): readonly PlacePhoto[] {
  const raw = entry.images;

  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((value): PlacePhoto[] => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return [];
    }

    const photo = value as RawPhoto;

    if (
      typeof photo.page !== 'string' ||
      !photo.page.startsWith(COMMONS_PAGE_PREFIX) ||
      photo.page.length === COMMONS_PAGE_PREFIX.length ||
      typeof photo.author !== 'string' ||
      photo.author.trim().length === 0 ||
      typeof photo.license !== 'string' ||
      photo.license.trim().length === 0
    ) {
      return [];
    }

    let page: URL;

    try {
      page = new URL(photo.page);
    } catch {
      return [];
    }

    if (
      page.protocol !== 'https:' ||
      page.hostname !== 'commons.wikimedia.org' ||
      page.pathname.startsWith('/wiki/File:') === false
    ) {
      return [];
    }

    let licenseUrl: string | null = null;

    if (
      typeof photo.license_url === 'string' &&
      /^https?:\/\//.test(photo.license_url)
    ) {
      try {
        const parsed = new URL(photo.license_url);

        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          licenseUrl = parsed.toString();
        }
      } catch {
        licenseUrl = null;
      }
    }

    return [
      {
        page: page.toString(),
        author: photo.author.trim(),
        license: photo.license.trim(),
        licenseUrl,
      },
    ];
  });
}

/**
 * Reads the photo metadata index from `data/places.json`.
 *
 * A missing file is an honest empty index rather than a fabricated photo set.
 */
export async function loadPlacePhotoIndex(
  datasetPath: string,
): Promise<ReadonlyMap<string, readonly PlacePhoto[]>> {
  const content = await readFile(path.join(datasetPath, 'places.json'), 'utf8');
  const parsed: unknown = JSON.parse(content);

  if (!Array.isArray(parsed)) {
    return new Map();
  }

  const index = new Map<string, readonly PlacePhoto[]>();

  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      continue;
    }

    const record = entry as Record<string, unknown>;

    if (typeof record.id !== 'string') {
      continue;
    }

    const photos = parseTrustedPhotos(record);

    if (photos.length > 0) {
      index.set(record.id, photos);
    }
  }

  return index;
}

/**
 * Locates the collection dataset folder from the API source or build folder.
 * The API container copies it to `/app/data`; locally it is the repository
 * `data/` folder at the root of the monorepo.
 */
export function findPhotoDatasetPath(fromDirectory: string): string {
  let current = path.resolve(fromDirectory);

  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(current, 'data');

    if (existsSync(path.join(candidate, 'places.json'))) {
      return candidate;
    }

    const parent = path.dirname(current);

    if (parent === current) {
      break;
    }

    current = parent;
  }

  throw new Error(
    `Could not locate the place photo dataset from ${fromDirectory}.`,
  );
}
