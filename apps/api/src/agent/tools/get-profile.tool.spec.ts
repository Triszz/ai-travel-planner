import { describe, expect, it } from 'vitest';

import type { GroupMember } from '../../plans/domain/group-member.js';
import type { Group } from '../../plans/domain/group.js';
import { getProfileTool } from './get-profile.tool.js';

const member = (
  userId: string,
  overrides: Partial<GroupMember> = {},
): GroupMember => ({
  groupId: 'g1',
  userId,
  status: 'active',
  spendingCapVnd: 500_000,
  ...overrides,
});

const group: Group = {
  id: 'g1',
  name: 'Group',
  budgetVnd: 2_000_000,
  ownerId: 'u1',
  members: [],
} as unknown as Group;

function tool(
  overrides: {
    member?: GroupMember | null;
    group?: Group | null;
    members?: GroupMember[];
    interests?: string[];
    visited?: string[];
  } = {},
) {
  return getProfileTool({
    findGroup: async () =>
      overrides.group === undefined ? group : overrides.group,
    findMember: async () =>
      overrides.member === undefined ? member('u1') : overrides.member,
    findMembers: async () => overrides.members ?? [member('u1'), member('u2')],
    findInterests: async () => overrides.interests ?? [],
    findVisitedPlaces: async () => overrides.visited ?? [],
  });
}

const context = { userId: 'u1', groupId: 'g1' };

describe('get_profile', () => {
  it('GP-01: uses the authenticated user, never a model-supplied id', async () => {
    const result = await tool().run({ member: 'me' }, context);

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data).toMatchObject({ memberId: 'u1' });
  });

  it('GP-02: an active member sees the group budget and the effective cap', async () => {
    const result = await tool({
      members: [
        member('u1', { spendingCapVnd: 500_000 }),
        member('u2', { spendingCapVnd: 200_000 }),
      ],
    }).run({ member: 'me' }, context);

    expect(result.ok && result.data).toMatchObject({
      budgetKind: 'group',
      groupTotalVnd: 2_000_000,
      spendingCapVnd: 500_000,
      effectiveCapVnd: 200_000,
    });
  });

  it('GP-03: null caps stay null, and a zero cap is real', async () => {
    const noCaps = await tool({
      member: member('u1', { spendingCapVnd: null }),
      members: [member('u1', { spendingCapVnd: null })],
    }).run({ member: 'me' }, context);

    expect(noCaps.ok && noCaps.data).toMatchObject({
      spendingCapVnd: null,
      effectiveCapVnd: null,
    });

    const zero = await tool({
      member: member('u1', { spendingCapVnd: 0 }),
      members: [
        member('u1', { spendingCapVnd: 0 }),
        member('u2', { spendingCapVnd: 900 }),
      ],
    }).run({ member: 'me' }, context);

    expect(zero.ok && zero.data).toMatchObject({ effectiveCapVnd: 0 });
  });

  it('GP-04: empty interests and visited places are honest empty arrays', async () => {
    const result = await tool().run({ member: 'me' }, context);

    expect(result.ok && result.data).toMatchObject({
      interests: [],
      visitedPlaceIds: [],
    });
  });

  it('GP-05: a stranger is NOT_AUTHORIZED', async () => {
    expect(
      await tool({ member: null }).run({ member: 'me' }, context),
    ).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('GP-06: an inactive member is NOT_AUTHORIZED', async () => {
    expect(
      await tool({ member: member('u1', { status: 'inactive' }) }).run(
        { member: 'me' },
        context,
      ),
    ).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
  });

  it('GP-07: another user cannot read a profile by changing the context id', async () => {
    const t = tool({
      member: null,
      members: [member('u2')],
    });

    expect(
      await t.run({ member: 'me' }, { userId: 'u1', groupId: 'g1' }),
    ).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('GP-08: an individual request has no group', async () => {
    const t = getProfileTool({
      findGroup: async () => null,
      findMember: async () => null,
      findMembers: async () => [],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
    });

    const result = await t.run(
      { member: 'me' },
      { userId: 'u1', groupId: null },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { budgetKind: 'individual', memberId: 'u1' },
    });
    expect(result.ok && 'groupTotalVnd' in result.data).toBe(false);
  });

  it('GP-09: rejects every model-supplied identity and unknown key', () => {
    const t = tool();

    // Corrected in M3-R3: `member` is the contract's required argument
    // (§3.1), so it is no longer an identity key to reject. Everything else
    // that could smuggle an identity stays rejected.
    for (const key of [
      'userId',
      'groupId',
      'memberId',
      'email',
      'displayName',
    ]) {
      expect(t.parse({ member: 'me', [key]: 'x' })).toMatchObject({
        ok: false,
        code: 'INVALID_ARGUMENTS',
      });
    }
  });

  it('GP-10: a repository failure is a documented tool error, never a crash', async () => {
    const t = getProfileTool({
      findGroup: async () => {
        throw new Error('db down');
      },
      findMember: async () => member('u1'),
      findMembers: async () => [],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
    });

    expect(await t.run({ member: 'me' }, context)).toMatchObject({
      ok: false,
      code: 'NO_DATA',
    });
  });

  it('GP-11: never returns a name, an email or a password hash', async () => {
    const result = await tool().run({ member: 'me' }, context);
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('@');
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('displayName');
  });

  it('GP-11b: a repository row carrying a name, an email or a hash is never copied out', async () => {
    const leaky = {
      ...member('u1'),
      email: 'leak@example.com',
      displayName: 'Leaky Name',
      passwordHash: 'argon2-secret',
    } as unknown as GroupMember;

    const result = await tool({
      member: leaky,
      members: [leaky, member('u2')],
    }).run({ member: 'me' }, context);

    const serialized = JSON.stringify(result);

    expect(result.ok).toBe(true);
    expect(serialized).not.toContain('leak@example.com');
    expect(serialized).not.toContain('Leaky Name');
    expect(serialized).not.toContain('argon2-secret');
  });
});

/**
 * R-3 (M3-R1). `agent-tools-contract.md:69` requires a `member` argument,
 * `:73` requires `requestId`, `:75` requires `amountVnd` for an individual
 * request. `:40-45` and `DECISIONS.md:49-52` define `member` as a participant
 * alias inside the caller's own request: `me` for the caller, `m1`/`m2` for
 * group participants, and never a raw user id.
 *
 * Scope note: aliases resolve only within one authenticated request. There is
 * no persistent alias storage (U1 is unresolved), so these tests describe the
 * alias map as an input to the tool, not as something the tool invents.
 */
describe('get_profile member alias (R-3)', () => {
  /** The alias map of one authenticated request, as D3 defines it. */
  const aliases = new Map([
    ['me', 'u1'],
    ['m1', 'u2'],
  ]);

  function aliasTool(
    overrides: {
      member?: GroupMember | null;
      members?: GroupMember[];
    } = {},
  ) {
    return getProfileTool({
      findGroup: async () => group,
      findMember: async () => overrides.member ?? member('u1'),
      findMembers: async () =>
        overrides.members ?? [member('u1'), member('u2')],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
      findAliases: async () => aliases,
    });
  }

  it('GP-12: member "me" resolves to the authenticated caller', async () => {
    const result = await aliasTool().run({ member: 'me' }, context);

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.data).toMatchObject({ memberId: 'u1' });
  });

  it('GP-13: a participant alias resolves only inside the caller request', async () => {
    const result = await aliasTool().run({ member: 'm1' }, context);

    expect(result.ok && result.data).toMatchObject({ memberId: 'u2' });
  });

  it('GP-14: a raw user id is never accepted as an alias', () => {
    const t = aliasTool();

    expect(t.parse({ member: 'u2' })).toMatchObject({ ok: true });

    // Parsing only proves the shape; resolution must refuse a raw id.
    return expect(t.run({ member: 'u2' }, context)).resolves.toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('GP-15: an unknown alias is NOT_AUTHORIZED', async () => {
    expect(await aliasTool().run({ member: 'm9' }, context)).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('GP-16: an alias of another group or request is NOT_AUTHORIZED', async () => {
    // The map of this request only knows `me` and `m1`.
    expect(await aliasTool().run({ member: 'm2' }, context)).toMatchObject({
      ok: false,
      code: 'NOT_AUTHORIZED',
    });
  });

  it('GP-16b: a refused alias names the valid ones, so the model can correct itself', async () => {
    const result = await aliasTool().run({ member: 'm2' }, context);
    const message = result.ok ? '' : result.message;

    expect(message).toContain('"m2"');
    expect(message).toContain('me, m1');
    // Request-scoped labels only: a raw user id is never echoed as an alias.
    expect(message).not.toContain('u1');
    expect(message).not.toContain('u2');
  });

  it('GP-17: a missing member argument is rejected', () => {
    expect(aliasTool().parse({})).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('GP-18: no model-controlled identity property is accepted beside member', () => {
    const t = aliasTool();

    for (const key of ['userId', 'groupId', 'memberId', 'role', 'email']) {
      expect(t.parse({ member: 'me', [key]: 'x' })).toMatchObject({
        ok: false,
        code: 'INVALID_ARGUMENTS',
      });
    }
  });

  it('GP-19: the result carries requestId, as the contract requires', async () => {
    const result = await aliasTool().run({ member: 'me' }, context);

    expect(result.ok && result.data).toHaveProperty('requestId');
  });

  it('GP-20: an individual request reports amountVnd', async () => {
    const individual = getProfileTool({
      findGroup: async () => null,
      findMember: async () => null,
      findMembers: async () => [],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
      findAliases: async () => new Map([['me', 'u1']]),
    });

    const result = await individual.run(
      { member: 'me' },
      { userId: 'u1', groupId: null },
    );

    expect(result.ok && result.data).toHaveProperty('amountVnd');
  });

  /**
   * D-5 (M3-R4 audit), second half: `get_profile.amountVnd` was always `null`.
   *
   * The tool accepts a `findIndividualAmountVnd` source, but the composition
   * root never supplied one (`agent.composition.ts`), so an individual request
   * always reported "no amount configured" — even when the run's own context
   * carried a real amount. The model then cannot tell what the person may
   * spend, which is the one number the tool exists to give.
   */
  it('GP-21: an individual amount from the request is reported, not null', async () => {
    const individual = getProfileTool({
      findGroup: async () => null,
      findMember: async () => null,
      findMembers: async () => [],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
      findAliases: async () => new Map([['me', 'u1']]),
      findIndividualAmountVnd: async () => 300_000,
    });

    const result = await individual.run(
      { member: 'me' },
      { userId: 'u1', groupId: null },
    );

    expect(result.ok && result.data).toMatchObject({
      budgetKind: 'individual',
      amountVnd: 300_000,
    });
  });

  it('GP-22: a genuinely absent amount is null, never 0 or a sentinel', async () => {
    const individual = getProfileTool({
      findGroup: async () => null,
      findMember: async () => null,
      findMembers: async () => [],
      findInterests: async () => [],
      findVisitedPlaces: async () => [],
      findAliases: async () => new Map([['me', 'u1']]),
      findIndividualAmountVnd: async () => null,
    });

    const result = await individual.run(
      { member: 'me' },
      { userId: 'u1', groupId: null },
    );

    expect(result.ok && result.data).toMatchObject({ amountVnd: null });
  });

  it('GP-23: reports the interests persisted for the authenticated member', async () => {
    // The HTTP composition wires findInterests to the member profile store, so
    // this asserts the tool passes through what that store returned for `me`.
    const result = await tool({ interests: ['cafe', 'history'] }).run(
      { member: 'me' },
      context,
    );

    expect(result.ok && result.data).toMatchObject({
      memberId: 'u1',
      interests: ['cafe', 'history'],
    });
  });

  it('GP-24: the profile payload carries no name, email or hash', async () => {
    const result = await tool({ interests: ['food'] }).run(
      { member: 'me' },
      context,
    );
    const data = (result.ok ? result.data : {}) as Record<string, unknown>;

    // A group request: exactly these keys, nothing else. The absence of a
    // name or an email is a property of the shape, not of this sample.
    expect(Object.keys(data).sort()).toEqual([
      'budgetKind',
      'effectiveCapVnd',
      'groupTotalVnd',
      'interests',
      'memberId',
      'requestId',
      'spendingCapVnd',
      'visitedPlaceIds',
    ]);

    const serialized = JSON.stringify(data);

    expect(serialized).not.toMatch(/@example\.com/);
    expect(serialized).not.toMatch(/passwordHash|displayName|authorization/i);
  });
});
