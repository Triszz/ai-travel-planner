import { describe, expect, it } from 'vitest';

import { parseToolArguments, type ArgumentSpec } from './tool-arguments.js';

const spec: ArgumentSpec = {
  member: { kind: 'string', required: true },
  hour: { kind: 'integer', required: false, min: 0, max: 23 },
  type: { kind: 'enum', required: false, values: ['cafe', 'museum'] },
};

describe('parseToolArguments', () => {
  it('ARG-01: accepts the required argument alone', () => {
    expect(parseToolArguments({ member: 'me' }, spec)).toEqual({
      ok: true,
      value: { member: 'me' },
    });
  });

  it('ARG-02: accepts optional arguments inside their bounds', () => {
    expect(
      parseToolArguments({ member: 'me', hour: 0, type: 'cafe' }, spec),
    ).toEqual({ ok: true, value: { member: 'me', hour: 0, type: 'cafe' } });

    expect(
      parseToolArguments({ member: 'me', hour: 23, type: 'museum' }, spec),
    ).toEqual({ ok: true, value: { member: 'me', hour: 23, type: 'museum' } });
  });

  it('ARG-03: rejects an unknown key instead of ignoring it', () => {
    const result = parseToolArguments({ member: 'me', userId: 'u1' }, spec);

    expect(result).toEqual({
      ok: false,
      code: 'INVALID_ARGUMENTS',
      message: expect.stringContaining('userId') as unknown as string,
    });
  });

  it('ARG-04: rejects a missing required argument', () => {
    expect(parseToolArguments({}, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('ARG-05: rejects a wrong type', () => {
    expect(parseToolArguments({ member: 5 }, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments({ member: 'me', hour: '3' }, spec)).toMatchObject(
      { ok: false, code: 'INVALID_ARGUMENTS' },
    );
  });

  it('ARG-06: rejects an empty string', () => {
    expect(parseToolArguments({ member: '   ' }, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('ARG-07: rejects an integer out of bounds and a fractional value', () => {
    expect(parseToolArguments({ member: 'me', hour: 24 }, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments({ member: 'me', hour: -1 }, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments({ member: 'me', hour: 1.5 }, spec)).toMatchObject(
      { ok: false, code: 'INVALID_ARGUMENTS' },
    );
  });

  it('ARG-08: rejects a value outside the enum', () => {
    expect(
      parseToolArguments({ member: 'me', type: 'restaurant' }, spec),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });

  it('ARG-09: rejects a null argument, which is not "absent"', () => {
    expect(parseToolArguments({ member: null }, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('ARG-10: rejects a non-object container', () => {
    expect(parseToolArguments(null, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments([], spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('ARG-11: does not mutate the input', () => {
    const input = { member: 'me', hour: 3 };

    parseToolArguments(input, spec);

    expect(input).toEqual({ member: 'me', hour: 3 });
  });

  it('ARG-12: rejects an inherited property such as a prototype key', () => {
    const input = Object.create({ member: 'me' }) as Record<string, unknown>;

    expect(parseToolArguments(input, spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('ARG-13: a custom prototype cannot inject an argument', () => {
    const input = Object.create({ member: 'me', hour: 1 }) as Record<
      string,
      unknown
    >;
    input.member = 'me';

    expect(parseToolArguments(input, spec)).toEqual({
      ok: true,
      value: { member: 'me' },
    });
  });

  it('ARG-14: rejects an array and accepts a JSON-parsed object', () => {
    expect(parseToolArguments([{ member: 'me' }], spec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments(JSON.parse('{"member":"me"}'), spec)).toEqual({
      ok: true,
      value: { member: 'me' },
    });
  });

  it('ARG-15: an array argument accepts a list and rejects a scalar', () => {
    const listSpec: ArgumentSpec = {
      stops: { kind: 'array', required: true, items: 'any' },
    };

    expect(parseToolArguments({ stops: [] }, listSpec)).toEqual({
      ok: true,
      value: { stops: [] },
    });
    expect(
      parseToolArguments({ stops: [{ place: 'p001' }] }, listSpec),
    ).toEqual({ ok: true, value: { stops: [{ place: 'p001' }] } });
    expect(parseToolArguments({ stops: 'nope' }, listSpec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
    expect(parseToolArguments({}, listSpec)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });
});
