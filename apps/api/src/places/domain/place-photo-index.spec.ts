import { describe, expect, it } from 'vitest';

import {
  findPhotoDatasetPath,
  loadPlacePhotoIndex,
  parseTrustedPhotos,
} from './place-photo-index.js';

function entry(images: unknown): Record<string, unknown> {
  return { id: 'p001', images };
}

const commons = {
  page: 'https://commons.wikimedia.org/wiki/File:War_Remnants_Museum.jpg',
  author: 'Christophe95',
  license: 'CC BY-SA 4.0',
  license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
};

describe('parseTrustedPhotos', () => {
  it('accepts a documented Commons file with author and licence', () => {
    expect(parseTrustedPhotos(entry([commons]))).toEqual([
      {
        page: commons.page,
        author: 'Christophe95',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
    ]);
  });

  it('keeps multiple photos in dataset order', () => {
    const second = {
      ...commons,
      page: 'https://commons.wikimedia.org/wiki/File:Vietnam_History_Museum_HCMC.JPG',
      author: 'Prenn',
    };

    expect(
      parseTrustedPhotos(entry([commons, second])).map((photo) => photo.author),
    ).toEqual(['Christophe95', 'Prenn']);
  });

  it('rejects pages that cannot be verified as Commons file pages', () => {
    const rejected = [
      { ...commons, page: 'https://www.flickr.com/photos/dekcuf/3813569499/' },
      { ...commons, page: 'http://meowpottery.com/index.php/vi/' },
      { ...commons, page: 'javascript:alert(1)' },
      { ...commons, page: 'https://commons.wikimedia.org/wiki/File:' },
      {
        ...commons,
        page: 'https://commons.wikimedia.org.evil.test/wiki/File:x.jpg',
      },
      { ...commons, author: '' },
      { ...commons, license: '' },
    ];

    for (const photo of rejected) {
      expect(parseTrustedPhotos(entry([photo]))).toEqual([]);
    }
  });

  it('omits unsafe licence URLs but keeps the photo attribution', () => {
    const parsed = parseTrustedPhotos(
      entry([{ ...commons, license_url: 'javascript:alert(1)' }]),
    );

    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.licenseUrl).toBeNull();
  });

  it('returns an honest empty list for absent or malformed metadata', () => {
    expect(parseTrustedPhotos({})).toEqual([]);
    expect(parseTrustedPhotos(entry(undefined))).toEqual([]);
    expect(parseTrustedPhotos(entry([null, 1, 'x.jpg']))).toEqual([]);
  });
});

describe('loadPlacePhotoIndex', () => {
  it('locates the repository data folder from API source and build paths', () => {
    const source = findPhotoDatasetPath(
      process.cwd() + '/apps/api/src/places/domain',
    );
    const build = findPhotoDatasetPath(
      process.cwd() + '/apps/api/dist/places/domain',
    );

    expect(source).toBe(build);
    expect(source.endsWith('data')).toBe(true);
  });

  it('loads the verified Commons references from the real collection dataset', async () => {
    const index = await loadPlacePhotoIndex(
      findPhotoDatasetPath(process.cwd() + '/apps/api/src/places/domain'),
    );
    const first = index.get('p001') ?? [];

    expect(first.length).toBeGreaterThan(0);
    for (const photo of first) {
      expect(photo.page).toMatch(
        /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/,
      );
      expect(photo.author.length).toBeGreaterThan(0);
      expect(photo.license.length).toBeGreaterThan(0);
      expect(photo.page).not.toContain('images/p001_');
    }
    expect(index.has('p062')).toBe(false);
  });
});
