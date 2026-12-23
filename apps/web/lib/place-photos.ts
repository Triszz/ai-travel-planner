/**
 * Turns a verified Wikimedia Commons file page into a display URL.
 *
 * The API deliberately stores no image URL: it returns only the Commons page
 * the source dataset cites. `Special:Redirect/file` is Wikimedia's own public
 * redirect endpoint, so the page name is passed through unchanged and the
 * browser fetches a real thumbnail from Commons. A malformed page becomes
 * `null`, which lets the caller render an honest error state instead of a
 * broken image.
 */

const COMMONS_PREFIX = "https://commons.wikimedia.org/wiki/File:";
const PHOTO_WIDTH = 960;

export interface PlacePhotoView {
  readonly page: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly imageUrl: string | null;
}

/** Returns a Commons thumbnail URL for a verified file page, or null. */
export function photoImageUrl(page: unknown): string | null {
  if (typeof page !== "string" || !page.startsWith(COMMONS_PREFIX)) {
    return null;
  }

  const fileName = page.slice(COMMONS_PREFIX.length);

  if (fileName.length === 0 || fileName.includes("#")) {
    return null;
  }

  try {
    const url = new URL(
      `https://commons.wikimedia.org/wiki/Special:Redirect/file/${fileName}`,
    );
    url.searchParams.set("width", String(PHOTO_WIDTH));

    return url.toString();
  } catch {
    return null;
  }
}

/** Builds display models while keeping dataset order and attribution. */
export function toPlacePhotoViews(
  photos: readonly {
    readonly page: string;
    readonly author: string;
    readonly license: string;
    readonly licenseUrl: string | null;
  }[],
): readonly PlacePhotoView[] {
  return photos.map((photo) => ({
    ...photo,
    imageUrl: photoImageUrl(photo.page),
  }));
}
