import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CheckInRepository } from '../../check-ins/check-in.repository.js';
import { InMemoryCheckInRepository } from '../../check-ins/in-memory-check-in.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import { InMemoryMemberProfileRepository } from '../../profile/in-memory-member-profile.repository.js';
import type { ModelProvider } from '../port/model-provider.js';
import {
  buildToolRegistry,
  type AgentDependencies,
} from './agent.composition.js';

/**
 * T-A2-F1: a missing CheckInRepository is *unavailable data*, not an empty
 * history.
 *
 * "The repository query succeeded and the member has no check-ins" and
 * "no repository was supplied at all" must never produce the same answer:
 * the first is `ok: true` with `visitedPlaceIds: []`, the second is the
 * tool's established `NO_DATA` error — exactly like the offline CLI, which
 * composes the registry from files plus synthetic `cli-*` identities and
 * therefore has no persisted check-in store to query.
 */

const validator = {
  validate: async () => ({ scheduleStatus: 'valid', validation: {} }),
} as unknown as PlanValidator;

async function harness(checkIns: CheckInRepository | undefined): Promise<{
  registry: ReturnType<typeof buildToolRegistry>;
  groupId: string;
}> {
  const groups = new InMemoryGroupStore();
  const created = await groups.create({
    name: 'MF group',
    totalBudgetVnd: 5_000_000,
    ownerId: 'u1',
  });
  await groups.joinGroup(created.id, 'u2');

  const deps: AgentDependencies = {
    places: new InMemoryPlaceRepository([]),
    groups,
    validator,
    model: {} as ModelProvider,
    referenceData: async () => ({ travelMatrix: null, weather: null }),
    now: () => Date.UTC(2026, 0, 1),
    // T-A2-F2: supplied empty profile store so profile NO_DATA cannot
    // mask the missing-checkIns semantics under test (MF-01/MF-06).
    profiles: new InMemoryMemberProfileRepository(),
    ...(checkIns === undefined ? {} : { checkIns }),
  };

  return { registry: buildToolRegistry(deps, created.id), groupId: created.id };
}

const failing: CheckInRepository = {
  list: async () => {
    throw new Error('db down');
  },
  checkIn: async () => {
    throw new Error('db down');
  },
  remove: async () => {
    throw new Error('db down');
  },
  has: async () => {
    throw new Error('db down');
  },
  find: async () => {
    throw new Error('db down');
  },
};

describe('get_profile missing-repository semantics (T-A2-F1)', () => {
  it('MF-01: a missing CheckInRepository is NO_DATA, never a successful empty list', async () => {
    const { registry, groupId } = await harness(undefined);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(JSON.stringify(result)).not.toContain('visitedPlaceIds');
    expect(result.ok).toBe(false);
  });

  it('MF-02: a repository returning no check-ins is a successful empty list', async () => {
    const { registry, groupId } = await harness(
      new InMemoryCheckInRepository(),
    );

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { memberId: 'u1', visitedPlaceIds: [] },
    });
  });

  it('MF-03: a repository failure is NO_DATA, distinguishable from MF-02', async () => {
    const { registry, groupId } = await harness(failing);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(JSON.stringify(result)).not.toContain('visitedPlaceIds');
  });

  it('MF-04: a repository with persisted check-ins returns their place IDs', async () => {
    const checkIns = new InMemoryCheckInRepository(
      undefined,
      (() => {
        let tick = 0;
        return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
      })(),
    );
    await checkIns.checkIn('u1', 'p002');
    await checkIns.checkIn('u1', 'p001');

    const { registry, groupId } = await harness(checkIns);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { memberId: 'u1', visitedPlaceIds: ['p001', 'p002'] },
    });
  });

  it('MF-05: the HTTP composition supplies CheckInRepository (module wiring)', async () => {
    const modulePath = join(
      fileURLToPath(new URL('.', import.meta.url)),
      'agent.module.ts',
    );
    const source = await readFile(modulePath, 'utf8');

    // The production path: CheckInsModule imported, CHECK_IN_REPOSITORY
    // injected into AGENT_LOOP_FOR and passed into buildAgentLoop deps.
    expect(source).toContain('CheckInsModule');
    expect(source).toContain('CHECK_IN_REPOSITORY');
    expect(source).toMatch(/checkIns,\s*\n\s*},/);
  });

  it('MF-06: the offline CLI path (no repository) yields NO_DATA from get_profile', async () => {
    // Option B: the CLI composes from files + synthetic cli-* identities and
    // has no persisted check-in store, so its registry is built exactly as
    // runCli builds it — without checkIns. The honest get_profile answer
    // there is NO_DATA (MF-01), never ok with an empty list.
    const { registry, groupId } = await harness(undefined);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'm1' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
  });
});
