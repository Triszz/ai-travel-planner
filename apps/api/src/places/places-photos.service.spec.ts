import { describe, expect, it } from 'vitest';

import { PlacePhotoService } from './places-photos.service.js';

const photo = (page: string) => ({
  page,
  author: 'Christophe95',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
});

describe('PlacePhotoService', () => {
  const first = photo(
    'https://commons.wikimedia.org/wiki/File:War_Remnants_Museum.jpg',
  );
  const second = photo(
    'https://commons.wikimedia.org/wiki/File:Vietnam_History_Museum_HCMC.JPG',
  );
  const service = new PlacePhotoService(
    new Map([
      ['p001', [first, second]],
      ['p002', []],
    ]),
  );

  it('PH-01: exposes only verified Commons references in source order', () => {
    const decorated = service.attach({
      id: 'p001',
      name: 'Museum',
    });

    expect(decorated.photos).toEqual([first, second]);
    expect(decorated.name).toBe('Museum');
  });

  it('PH-02: an unknown or empty source yields an empty photo list', () => {
    expect(service.attach({ id: 'p002' }).photos).toEqual([]);
    expect(service.attach({ id: 'p999' }).photos).toEqual([]);
  });

  it('PH-03: decoration does not mutate the stored place', () => {
    const original = { id: 'p001', name: 'Museum' };

    service.attach(original);

    expect(original).not.toHaveProperty('photos');
  });
});
