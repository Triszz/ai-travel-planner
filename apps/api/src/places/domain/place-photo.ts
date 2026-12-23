/**
 * A photograph of a place whose source the shared dataset records.
 *
 * `page` is the Wikimedia Commons file page the dataset cites. The API never
 * invents an image URL: a client resolves the page to a thumbnail through
 * Commons' own redirect endpoint, and keeps `page` as the attribution link.
 */
export interface PlacePhoto {
  readonly page: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string | null;
}
