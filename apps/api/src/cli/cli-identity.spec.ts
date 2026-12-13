import { describe, expect, it } from 'vitest';

import {
  cliIdentity,
  cliUserId,
  describeParticipants,
} from './cli-identity.js';
import { parseRequest } from './requests.js';

const group = {
  id: 'r02',
  asOf: '2026-12-14',
  dates: ['2026-12-15'],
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

function request() {
  const parsed = parseRequest(group);

  if (typeof parsed === 'string') throw new Error(parsed);

  return parsed;
}

describe('CLI identity', () => {
  it('CI-01: the stored user id is never the request member id', () => {
    const identity = cliIdentity(request());

    expect(identity.callerUserId).toBe(cliUserId('r02', 'm1'));

    for (const userId of identity.memberIdByUserId.keys()) {
      expect(['m1', 'm2', 'm3']).not.toContain(userId);
    }
  });

  it('CI-02: me is the caller, and every member is reachable under one alias', () => {
    const identity = cliIdentity(request());

    expect(identity.memberIdByAlias.get('me')).toBe('m1');
    expect([...identity.memberIdByAlias.values()].sort()).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });

  it('CI-03: the alias map and the member map agree', () => {
    const identity = cliIdentity(request());

    for (const [alias, memberId] of identity.memberIdByAlias) {
      expect(identity.memberIdByUserId.get(identity.aliases.get(alias)!)).toBe(
        memberId,
      );
    }
  });

  it('CI-04: an individual request has one member', () => {
    const parsed = parseRequest({
      ...group,
      budget: { kind: 'individual', amount: 300000 },
      interests: { me: [] },
    });

    if (typeof parsed === 'string') throw new Error(parsed);

    const identity = cliIdentity(parsed);

    expect([...identity.memberIdByAlias]).toEqual([['me', 'me']]);
  });

  it('CI-05: the prompt line names the mapping explicitly', () => {
    expect(describeParticipants(cliIdentity(request()))).toContain(
      'me is request member m1',
    );
  });
});
