import { describe, expect, it } from 'vitest';

import {
  parseRequest,
  parseRequestsFile,
  requestMemberCaps,
  requestMemberIds,
} from './requests.js';

const individual = {
  id: 'r01',
  asOf: '2026-12-14',
  dates: ['2026-12-19'],
  hours: { from: '09:00', to: '21:00' },
  startingPoint: 'p001',
  budget: { kind: 'individual', amount: 300000 },
  interests: { me: ['history'] },
};

const group = {
  id: 'r02',
  asOf: '2026-12-14',
  dates: ['2026-12-15', '2026-12-16'],
  hours: { from: '08:00', to: '20:00' },
  startingPoint: 'p014',
  budget: {
    kind: 'group',
    total: 900000,
    members: [
      { id: 'm1', cap: 200000 },
      { id: 'm2', cap: 400000 },
      { id: 'm3' },
    ],
  },
  interests: { m1: ['art'], m2: ['food'], m3: ['shopping'] },
};

describe('request file', () => {
  it('RQ-01: an individual request is parsed with its amount', () => {
    const parsed = parseRequest(individual);

    expect(typeof parsed).not.toBe('string');
    expect(parsed).toMatchObject({
      id: 'r01',
      dates: ['2026-12-19'],
      hours: { from: '09:00', to: '21:00' },
      budget: { kind: 'individual', amount: 300000 },
    });
  });

  it('RQ-02: a group request keeps every member and its cap', () => {
    const parsed = parseRequest(group);

    expect(typeof parsed).not.toBe('string');
    expect(parsed).toMatchObject({
      budget: {
        kind: 'group',
        total: 900000,
        members: [
          { id: 'm1', cap: 200000 },
          { id: 'm2', cap: 400000 },
          { id: 'm3', cap: null },
        ],
      },
    });
  });

  it('RQ-03: member ids and caps are the request’s own', () => {
    const parsed = parseRequest(group);

    if (typeof parsed === 'string') throw new Error(parsed);

    expect(requestMemberIds(parsed)).toEqual(['m1', 'm2', 'm3']);
    expect([...requestMemberCaps(parsed)]).toEqual([
      ['m1', 200000],
      ['m2', 400000],
      ['m3', null],
    ]);
  });

  it('RQ-04: an individual request has one member, "me"', () => {
    const parsed = parseRequest(individual);

    if (typeof parsed === 'string') throw new Error(parsed);

    expect(requestMemberIds(parsed)).toEqual(['me']);
  });

  it('RQ-05: a missing hours window is an error, never an all-day default', () => {
    const { hours: _hours, ...withoutHours } = individual;

    expect(parseRequest(withoutHours)).toContain('"hours"');
  });

  it('RQ-06: from must be before to', () => {
    expect(
      parseRequest({ ...individual, hours: { from: '18:00', to: '09:00' } }),
    ).toContain('before');
  });

  it('RQ-07: a missing starting point is an error', () => {
    const { startingPoint: _start, ...withoutStart } = individual;

    expect(parseRequest(withoutStart)).toContain('startingPoint');
  });

  it('RQ-08: an individual budget without an amount is an error', () => {
    expect(
      parseRequest({ ...individual, budget: { kind: 'individual' } }),
    ).toContain('amount');
  });

  it('RQ-09: duplicate group member ids are an error', () => {
    expect(
      parseRequest({
        ...group,
        budget: {
          kind: 'group',
          total: 100,
          members: [{ id: 'm1' }, { id: 'm1' }],
        },
        interests: { m1: [] },
      }),
    ).toContain('different');
  });

  it('RQ-10: interests are required for every member', () => {
    expect(parseRequest({ ...group, interests: { m1: ['art'] } })).toContain(
      'interests.m2',
    );
  });

  it('RQ-11: a file of two requests parses both, in order', () => {
    const parsed = parseRequestsFile(
      `${JSON.stringify(individual)}\n${JSON.stringify(group)}\n`,
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.requests.map((request) => request.id)).toEqual([
      'r01',
      'r02',
    ]);
  });

  it('RQ-12: malformed JSONL reports the line number', () => {
    const parsed = parseRequestsFile(
      `${JSON.stringify(individual)}\nnot json\n`,
    );

    expect(parsed).toMatchObject({ ok: false, line: 2 });
  });

  it('RQ-13: an invalid request reports its line number and reason', () => {
    const parsed = parseRequestsFile(
      `${JSON.stringify({ ...individual, dates: [] })}\n`,
    );

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.line).toBe(1);
    expect(parsed.ok === false && parsed.message).toContain('dates');
  });

  it('RQ-14: a duplicated request id is rejected', () => {
    const parsed = parseRequestsFile(
      `${JSON.stringify(individual)}\n${JSON.stringify({ ...individual, dates: ['2026-12-20'] })}\n`,
    );

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.line).toBe(2);
  });

  it('RQ-15: an empty file is rejected', () => {
    expect(parseRequestsFile('\n\n')).toMatchObject({ ok: false, line: null });
  });

  it('RQ-16: blank lines are ignored', () => {
    const parsed = parseRequestsFile(
      `\n${JSON.stringify(individual)}\n\n${JSON.stringify(group)}\n\n`,
    );

    expect(parsed.ok && parsed.requests).toHaveLength(2);
  });
});
