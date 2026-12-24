import { describe, expect, it } from 'vitest';

import {
  containsSensitiveShape,
  safeError,
  sanitizeAttributes,
  type AttributeSpec,
} from './redaction.js';

/**
 * Fixtures are obviously fake and are assembled from parts, so no real
 * credential or personal address can ever be copied into this file.
 */
const FAKE_KEY = ['AIza', 'Sy', 'FAKEfakeFAKEfakeFAKEfake123'].join('');
const FAKE_EMAIL = ['someone', 'example.test'].join('@');
const FAKE_NAME = 'Nguyen Van Fake';
const FAKE_PASSWORD = 'hunter2-not-a-real-password';
const FAKE_TOKEN =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.c2lnbmF0dXJlLWZha2U';

const SPEC: AttributeSpec = {
  tool: { kind: 'enum', values: ['search_places', 'get_weather'] },
  model: { kind: 'identifier' },
  count: { kind: 'integer' },
  ok: { kind: 'boolean' },
  ruleCodes: { kind: 'codes', values: ['CLOSED', 'OVER_CAP'] },
};

/** The serialised form is what a reader of the log would actually see. */
function serialized(attributes: unknown): string {
  return JSON.stringify(attributes);
}

describe('redaction boundary', () => {
  it('RD-01: an API key in a nested object never reaches the output', () => {
    const attributes = sanitizeAttributes(SPEC, {
      model: 'gemini-3.5-flash-lite',
      config: { apiKey: FAKE_KEY, nested: { deeper: FAKE_KEY } },
    });

    expect(serialized(attributes)).not.toContain(FAKE_KEY);
    expect(attributes).toEqual({ model: 'gemini-3.5-flash-lite' });
  });

  it('RD-02: an Authorization header never reaches the output', () => {
    const attributes = sanitizeAttributes(SPEC, {
      headers: { authorization: `Bearer ${FAKE_TOKEN}` },
      tool: 'get_weather',
    });

    const line = serialized(attributes);

    expect(line).not.toContain(FAKE_TOKEN);
    expect(line).not.toContain('Bearer');
    expect(attributes).toEqual({ tool: 'get_weather' });
  });

  it('RD-03: a password and a refresh token never reach the output', () => {
    const attributes = sanitizeAttributes(SPEC, {
      password: FAKE_PASSWORD,
      refreshToken: FAKE_TOKEN,
      count: 3,
    });

    const line = serialized(attributes);

    expect(line).not.toContain(FAKE_PASSWORD);
    expect(line).not.toContain(FAKE_TOKEN);
    expect(attributes).toEqual({ count: 3 });
  });

  it('RD-04: member email and name fields never reach the output', () => {
    const attributes = sanitizeAttributes(SPEC, {
      email: FAKE_EMAIL,
      displayName: FAKE_NAME,
      member: { name: FAKE_NAME, email: FAKE_EMAIL },
    });

    const line = serialized(attributes);

    expect(line).not.toContain(FAKE_EMAIL);
    expect(line).not.toContain(FAKE_NAME);
    expect(attributes).toEqual({});
  });

  it('RD-05: a sensitive value inside an error object never reaches the output', () => {
    // Only the name and a code-shaped field survive; the message is never read.
    const error = Object.assign(new Error(`failed with key ${FAKE_KEY}`), {
      name: 'TypeError',
      code: 'UNAUTHENTICATED',
      config: { headers: { authorization: `Bearer ${FAKE_TOKEN}` } },
    });

    const safe = safeError(error);

    expect(serialized(safe)).not.toContain(FAKE_KEY);
    expect(serialized(safe)).not.toContain(FAKE_TOKEN);
    expect(safe).toEqual({
      errorName: 'TypeError',
      errorCode: 'UNAUTHENTICATED',
    });
  });

  it('RD-06: a sensitive value inside a nested array never reaches the output', () => {
    const attributes = sanitizeAttributes(SPEC, {
      tool: 'search_places',
      items: [FAKE_KEY, `Bearer ${FAKE_TOKEN}`, { email: FAKE_EMAIL }],
    });

    const line = serialized(attributes);

    expect(line).not.toContain(FAKE_KEY);
    expect(line).not.toContain(FAKE_TOKEN);
    expect(line).not.toContain(FAKE_EMAIL);
    expect(attributes).toEqual({ tool: 'search_places' });
  });

  it('RD-07: an unexpected property not in the allowlist is dropped', () => {
    const attributes = sanitizeAttributes(SPEC, {
      tool: 'get_weather',
      prompt: 'Plan 2026-12-14: take me to the museum',
      draft: { days: [] },
      surprise: 'anything at all',
    });

    expect(attributes).toEqual({ tool: 'get_weather' });
  });

  it('RD-08: normal non-sensitive operational metadata stays usable', () => {
    const attributes = sanitizeAttributes(SPEC, {
      tool: 'search_places',
      model: 'gemini-3.5-flash-lite',
      count: 7,
      ok: true,
      ruleCodes: 'OVER_CAP,CLOSED,OVER_CAP',
    });

    expect(attributes).toEqual({
      tool: 'search_places',
      model: 'gemini-3.5-flash-lite',
      count: 7,
      ok: true,
      // Sorted and de-duplicated, so a later metric does not double count.
      ruleCodes: 'CLOSED,OVER_CAP',
    });
  });

  it('RD-09: a value of the wrong kind is dropped, never coerced', () => {
    const attributes = sanitizeAttributes(SPEC, {
      count: 'seven',
      ok: 'true',
      model: 42,
      ruleCodes: 'NOT_A_RULE',
    });

    expect(attributes).toEqual({});
  });

  it('RD-10: an email hidden inside an identifier-shaped field is refused', () => {
    const attributes = sanitizeAttributes(SPEC, { model: FAKE_EMAIL });

    expect(attributes).toEqual({});
    expect(containsSensitiveShape(FAKE_EMAIL)).toBe(true);
  });

  it('RD-11: prototype keys are not read', () => {
    const inherited = Object.create({ tool: 'get_weather' }) as Record<
      string,
      unknown
    >;

    inherited.count = 1;

    expect(sanitizeAttributes(SPEC, inherited)).toEqual({ count: 1 });
  });
});
