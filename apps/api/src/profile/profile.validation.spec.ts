import { describe, expect, it } from 'vitest';

import { MAX_INTERESTS } from './interests.js';
import { parseUpdateInterestsBody } from './profile.validation.js';

describe('parseUpdateInterestsBody', () => {
  it('PV-01: accepts known interests', () => {
    expect(
      parseUpdateInterestsBody({ interests: ['cafe', 'history'] }),
    ).toEqual({ interests: ['cafe', 'history'] });
  });

  it('PV-02: accepts an empty list', () => {
    expect(parseUpdateInterestsBody({ interests: [] })).toEqual({
      interests: [],
    });
  });

  it('PV-03: refuses an unknown interest', () => {
    expect(() =>
      parseUpdateInterestsBody({ interests: ['skydiving'] }),
    ).toThrow(/not a known interest/);
  });

  it('PV-04: refuses a duplicate', () => {
    expect(() =>
      parseUpdateInterestsBody({ interests: ['cafe', 'cafe'] }),
    ).toThrow(/more than once/);
  });

  it('PV-05: refuses a non-string element', () => {
    expect(() => parseUpdateInterestsBody({ interests: [42] })).toThrow(
      /must be a string/,
    );
  });

  it('PV-06: refuses a non-array', () => {
    expect(() => parseUpdateInterestsBody({ interests: 'cafe' })).toThrow(
      /must be an array/,
    );
  });

  it('PV-07: refuses more than the maximum', () => {
    const tooMany = Array.from(
      { length: MAX_INTERESTS + 1 },
      (_, index) => `interest-${index}`,
    );

    expect(() => parseUpdateInterestsBody({ interests: tooMany })).toThrow(
      /at most/,
    );
  });

  it('PV-08: refuses an unknown field instead of ignoring it', () => {
    expect(() =>
      parseUpdateInterestsBody({ interests: [], displayName: 'Mai' }),
    ).toThrow(/Unknown field/);
  });

  it('PV-09: refuses a non-object body', () => {
    expect(() => parseUpdateInterestsBody(null)).toThrow(/JSON object/);
    expect(() => parseUpdateInterestsBody([])).toThrow(/JSON object/);
  });
});
