import { describe, expect, it } from 'vitest';

import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import { TrustedRequestContextBuilder } from './trusted-request-context.js';
import type { PlanningRunInput } from './planning-run.request.js';

/**
 * The trust boundary of a run.
 *
 * Every authorization fact comes from the group store, keyed by the session
 * user. The request only selects a group, and only after membership is found.
 */

const GROUP = '660e8400-e29b-41d4-a716-446655440000';

function input(overrides: Partial<PlanningRunInput> = {}): PlanningRunInput {
  return {
    prompt: 'A museum day',
    date: '2026-12-14',
    groupId: null,
    hoursFrom: '09:00',
    hoursTo: '17:00',
    startingPoint: 'p001',
    amountVnd: null,
    ...overrides,
  };
}

async function harness() {
  const groups = new InMemoryGroupStore();
  const group = await groups.create({
    name: 'Trust group',
    totalBudgetVnd: 2_000_000,
    ownerId: 'owner-1',
  });

  await groups.joinGroup(group.id, 'member-1');
  await groups.setMemberCap(group.id, 'member-1', 400_000);
  await groups.joinGroup(group.id, 'left-1');
  await groups.setMemberStatus(group.id, 'left-1', 'inactive');

  return {
    groups,
    groupId: group.id,
    builder: new TrustedRequestContextBuilder(groups),
  };
}

async function refusal(promise: Promise<unknown>): Promise<number | string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProblemDetailsException) {
      return error.status;
    }

    throw error;
  }

  return 'NOT_REFUSED';
}

describe('TrustedRequestContextBuilder', () => {
  it('TC-01: an active member gets the group role, total and caps from the store', async () => {
    const { builder, groupId } = await harness();

    const context = await builder.build('member-1', input({ groupId }));

    expect(context).toMatchObject({
      userId: 'member-1',
      groupId,
      memberRole: 'member',
      groupTotalBudgetVnd: 2_000_000,
      memberSpendingCapVnd: 400_000,
      amountVnd: null,
    });
    // Inactive members are not participants.
    expect(context.members.map((member) => member.userId)).toEqual([
      'owner-1',
      'member-1',
    ]);
  });

  it('TC-02: the owner role is read from the store, not from the caller', async () => {
    const { builder, groupId } = await harness();

    const context = await builder.build('owner-1', input({ groupId }));

    expect(context.memberRole).toBe('owner');
  });

  it('TC-03: a non-member is the uniform 404', async () => {
    const { builder, groupId } = await harness();

    expect(await refusal(builder.build('stranger-1', input({ groupId })))).toBe(
      404,
    );
  });

  it('TC-04: a removed (inactive) member is the uniform 404', async () => {
    const { builder, groupId } = await harness();

    expect(await refusal(builder.build('left-1', input({ groupId })))).toBe(
      404,
    );
  });

  it('TC-05: an unknown group is the same 404 as not being a member', async () => {
    const { builder } = await harness();

    expect(
      await refusal(builder.build('member-1', input({ groupId: GROUP }))),
    ).toBe(404);
  });

  it('TC-06: a group request drops any individual amount', async () => {
    const { builder, groupId } = await harness();

    const context = await builder.build(
      'member-1',
      input({ groupId, amountVnd: 100 }),
    );

    // The service never trusts a body amount for a group run, even if a
    // caller constructs the input directly instead of going through parsing.
    expect(context.amountVnd).toBeNull();
    expect(context.groupTotalBudgetVnd).toBe(2_000_000);
  });

  it('TC-07: an individual request has no group budget and no cap', async () => {
    const { builder } = await harness();

    const context = await builder.build(
      'member-1',
      input({ amountVnd: 300_000 }),
    );

    expect(context).toMatchObject({
      groupId: null,
      memberRole: null,
      groupTotalBudgetVnd: null,
      memberSpendingCapVnd: null,
      amountVnd: 300_000,
    });
    expect(context.members).toEqual([
      { userId: 'member-1', role: 'member', spendingCapVnd: null },
    ]);
  });

  it('TC-08: the trip intent is carried verbatim', async () => {
    const { builder } = await harness();

    const context = await builder.build('member-1', input());

    expect(context).toMatchObject({
      date: '2026-12-14',
      dates: ['2026-12-14'],
      hoursFrom: '09:00',
      hoursTo: '17:00',
      startingPoint: 'p001',
    });
  });
});
