import { beforeEach, describe, expect, it } from 'vitest';

import {
  InMemoryCompanionRepository,
  type KnownCompanionMember,
} from './in-memory-companion.repository.js';
import { CompanionsService } from './companions.service.js';
import { matchExplanation, matchScore } from './domain/companion.js';

/**
 * TC-1..TC-n: the Travel Companions rules at the service level, with the
 * in-memory store. Every case names the rule it proves.
 */

interface TestAccount {
  readonly id: string;
  adminRole: string;
}

function members(): Map<string, KnownCompanionMember> {
  return new Map<string, KnownCompanionMember>([
    ['u1', { displayName: 'An', interests: ['food', 'history', 'art'] }],
    ['u2', { displayName: 'Binh', interests: ['food', 'history'] }],
    ['u3', { displayName: 'Chi', interests: ['nature'] }],
    ['u4', { displayName: 'Dung', interests: [] }],
  ]);
}

describe('Travel Companions', () => {
  let repo: InMemoryCompanionRepository;
  let service: CompanionsService;
  let accounts: Map<string, TestAccount>;

  beforeEach(() => {
    repo = new InMemoryCompanionRepository(members());
    accounts = new Map<string, TestAccount>(
      ['u1', 'u2', 'u3', 'u4'].map((id) => [id, { id, adminRole: 'NONE' }]),
    );
    service = new CompanionsService({
      companions: repo,
      accounts: {
        findAccount: async (userId) => accounts.get(userId) ?? null,
      },
    });
  });

  it('TC-01: a member is opted out by default', async () => {
    expect(await service.state('u1')).toEqual({
      optedIn: false,
      optedInAt: null,
    });
  });

  it('TC-02: opt-in persists and is idempotent', async () => {
    const first = await service.optIn('u1');
    const second = await service.optIn('u1');

    expect(first.optedIn).toBe(true);
    // The same decision keeps its original time.
    expect(second.optedInAt).toBe(first.optedInAt);
    expect((await service.state('u1')).optedIn).toBe(true);
  });

  it('TC-03: opt-out excludes the member from the next candidate query', async () => {
    await service.optIn('u1');
    await service.optIn('u2');

    const before = await service.candidates('u1', {});
    expect(before.items.map((item) => item.userId)).toContain('u2');

    await service.optOut('u2');

    const after = await service.candidates('u1', {});
    expect(after.items.map((item) => item.userId)).not.toContain('u2');
  });

  it('TC-04: only opted-in members are candidates, never the caller', async () => {
    await service.optIn('u1');

    const list = await service.candidates('u1', {});

    // u2..u4 never opted in, and u1 is the caller.
    expect(list.items).toEqual([]);
    expect(list.total).toBe(0);
  });

  it('TC-05: a member who has not opted in cannot browse', async () => {
    await service.optIn('u2');

    await expect(service.candidates('u1', {})).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });

  it('TC-06: the score is the Jaccard index, best first, and explained', async () => {
    await service.optIn('u1');
    await service.optIn('u2');
    await service.optIn('u3');

    const list = await service.candidates('u1', {});

    // u1 {food, history, art} vs u2 {food, history}: 2 shared of 3 union = 67.
    // u1 vs u3 {nature}: 0 shared of 4 = 0.
    expect(list.items[0]).toMatchObject({
      userId: 'u2',
      score: 67,
      sharedInterests: ['food', 'history'],
      explanation: 'You both like food, history.',
    });
    expect(list.items[1]).toMatchObject({ userId: 'u3', score: 0 });
  });

  it('TC-07: the score is symmetric and bounded, and empty profiles score 0', () => {
    expect(matchScore(['food'], ['food']).score).toBe(100);
    expect(matchScore([], []).score).toBe(0);
    expect(matchScore(['a', 'b'], ['b', 'c']).score).toBe(33);
    expect(matchScore(['a', 'b'], ['b', 'c']).score).toBe(
      matchScore(['b', 'c'], ['a', 'b']).score,
    );
    expect(matchExplanation([])).toBe('No shared interests yet.');
  });

  it('TC-08: the explanation names only shared interests', async () => {
    await service.optIn('u1');
    await service.optIn('u2');

    const [candidate] = (await service.candidates('u1', {})).items;

    expect(candidate!.explanation).not.toContain('nature');
    expect(candidate!.explanation).toContain('food');
  });

  it('TC-09: a block persists and excludes both directions', async () => {
    await service.optIn('u1');
    await service.optIn('u2');

    await service.block('u1', 'u2');

    expect((await service.candidates('u1', {})).items).toEqual([]);
    expect((await service.candidates('u2', {})).items).toEqual([]);
    expect(await repo.isBlockedBetween('u2', 'u1')).toBe(true);
    expect(await service.blocks('u1')).toEqual([
      expect.objectContaining({ userId: 'u2', displayName: 'Binh' }),
    ]);
  });

  it('TC-10: a member cannot block themselves', async () => {
    await expect(service.block('u1', 'u1')).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST_BODY',
    });
  });

  it('TC-11: a duplicate block is a success, not a conflict', async () => {
    await service.block('u1', 'u2');
    await expect(service.block('u1', 'u2')).resolves.toBeUndefined();
  });

  it('TC-12: blocking an unknown member is a 404', async () => {
    await expect(service.block('u1', 'nobody')).rejects.toMatchObject({
      status: 404,
      code: 'COMPANION_NOT_FOUND',
    });
  });

  it('TC-13: unblocking restores matching', async () => {
    await service.optIn('u1');
    await service.optIn('u2');
    await service.block('u1', 'u2');

    await service.unblock('u1', 'u2');

    expect(
      (await service.candidates('u1', {})).items.map((i) => i.userId),
    ).toEqual(['u2']);
    // The block row is the only thing removed: the opt-in is untouched.
    expect((await service.state('u2')).optedIn).toBe(true);
  });

  it('TC-14: a report persists and is private to its reporter', async () => {
    const report = await service.report('u1', {
      userId: 'u2',
      category: 'spam',
      detail: 'Repeated unwanted messages.',
    });

    expect(report.reportedUserId).toBe('u2');
    expect(await service.ownReports('u1')).toHaveLength(1);
    // The reported member has no way to see it: they filed nothing.
    expect(await service.ownReports('u2')).toEqual([]);
  });

  it('TC-15: an invalid category or an empty detail is refused', async () => {
    await expect(
      service.report('u1', { userId: 'u2', category: 'nonsense', detail: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.report('u1', { userId: 'u2', category: 'spam', detail: '  ' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('TC-16: a member cannot report themselves', async () => {
    await expect(
      service.report('u1', { userId: 'u1', category: 'spam', detail: 'me' }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST_BODY',
    });
  });

  it('TC-17: a repeated identical report creates one row', async () => {
    const first = await service.report('u1', {
      userId: 'u2',
      category: 'spam',
      detail: 'one',
    });
    const second = await service.report('u1', {
      userId: 'u2',
      category: 'spam',
      detail: 'two',
    });

    expect(second.id).toBe(first.id);
    expect(await service.ownReports('u1')).toHaveLength(1);
  });

  it('TC-18: an unknown field in a report body is rejected', async () => {
    await expect(
      service.report('u1', {
        userId: 'u2',
        category: 'spam',
        detail: 'x',
        reporterId: 'u3',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST_BODY' });
  });

  it('TC-19: only an admin reads the moderation queue', async () => {
    await service.report('u1', {
      userId: 'u2',
      category: 'harassment',
      detail: 'Abusive messages.',
    });

    await expect(service.moderationQueue('u1', {})).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    accounts.get('u3')!.adminRole = 'ADMIN';

    const queue = await service.moderationQueue('u3', {});

    expect(queue.total).toBe(1);
    expect(queue.items[0]).toMatchObject({
      reporterId: 'u1',
      reportedUserId: 'u2',
      reporterDisplayName: 'An',
      reportedDisplayName: 'Binh',
    });
  });

  it('TC-20: an unknown caller is refused everywhere', async () => {
    accounts.delete('u1');

    await expect(service.state('u1')).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_TOKEN',
    });
    await expect(service.optIn('u1')).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.blocks('u1')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('TC-21: paging is validated and stable', async () => {
    await service.optIn('u1');
    await service.optIn('u2');
    await service.optIn('u3');
    await service.optIn('u4');

    const page = await service.candidates('u1', { limit: '1', offset: '0' });

    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.limit).toBe(1);

    await expect(
      service.candidates('u1', { limit: '0' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('TC-22: one member cannot change another member opt-in state', async () => {
    await service.optIn('u1');

    // The API has no operation naming another member's opt-in: every call is
    // scoped by the caller id. Opting out only touches the caller's own row.
    await service.optOut('u2');

    expect((await service.state('u1')).optedIn).toBe(true);
  });
});
