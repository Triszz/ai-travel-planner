import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { InMemoryCheckInRepository } from '../../check-ins/in-memory-check-in.repository.js';
import { InMemoryGroupStore } from '../../groups/in-memory-group.store.js';
import { InMemoryPlaceRepository } from '../../places/repositories/in-memory/in-memory-place.repository.js';
import type { PlanValidator } from '../../plans/domain/plan-validator.js';
import { InMemoryMemberProfileRepository } from '../../profile/in-memory-member-profile.repository.js';
import type { MemberProfileRepository } from '../../profile/member-profile.repository.js';
import type { ModelProvider } from '../port/model-provider.js';
import {
  buildToolRegistry,
  type AgentDependencies,
} from './agent.composition.js';

/**
 * T-A2-F2: a missing MemberProfileRepository is *unavailable profile data*,
 * not an empty interests list.
 *
 * "The repository was queried and the member has no recorded interests"
 * (`ok: true`, `interests: []`) must never be produced by a composition that
 * was supplied no profile store at all (the offline CLI, unit-test
 * harnesses without a database). Absence takes the tool's established
 * `NO_DATA` path, exactly like a repository failure (T-A2-F1 semantics,
 * applied to interests).
 */

const validator = {
  validate: async () => ({ scheduleStatus: 'valid', validation: {} }),
} as unknown as PlanValidator;

async function harness(profiles: MemberProfileRepository | undefined): Promise<{
  registry: ReturnType<typeof buildToolRegistry>;
  groupId: string;
}> {
  const groups = new InMemoryGroupStore();
  const created = await groups.create({
    name: 'PF group',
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
    // A real (empty) check-in store, so visited-place semantics (T-A2-F1)
    // cannot mask the profile semantics under test here.
    checkIns: new InMemoryCheckInRepository(),
    ...(profiles === undefined ? {} : { profiles }),
  };

  return { registry: buildToolRegistry(deps, created.id), groupId: created.id };
}

const failingProfiles: MemberProfileRepository = {
  findInterests: async () => {
    throw new Error('db down');
  },
  saveInterests: async () => {
    throw new Error('db down');
  },
};

describe('get_profile missing-profile semantics (T-A2-F2)', () => {
  it('PF-01: a member with recorded interests receives them', async () => {
    const profiles = new InMemoryMemberProfileRepository();
    await profiles.saveInterests('u1', ['cafe', 'history']);

    const { registry, groupId } = await harness(profiles);
    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { memberId: 'u1', interests: ['cafe', 'history'] },
    });
  });

  it('PF-02: a successful query with no recorded interests is ok with []', async () => {
    const { registry, groupId } = await harness(
      new InMemoryMemberProfileRepository(),
    );

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { memberId: 'u1', interests: [] },
    });
  });

  it('PF-03: a missing MemberProfileRepository is NO_DATA, never ok with []', async () => {
    const { registry, groupId } = await harness(undefined);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('interests');
  });

  it('PF-04: a repository failure is NO_DATA, distinguishable from PF-02', async () => {
    const { registry, groupId } = await harness(failingProfiles);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
    expect(JSON.stringify(result)).not.toContain('interests');
  });

  it('PF-05: member isolation — each member receives only their own interests', async () => {
    const profiles = new InMemoryMemberProfileRepository();
    await profiles.saveInterests('u1', ['cafe']);
    await profiles.saveInterests('u2', ['museum', 'park']);

    const { registry, groupId } = await harness(profiles);

    const mine = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u1', groupId },
    );
    const theirs = await registry.dispatch(
      'get_profile',
      { member: 'me' },
      { userId: 'u2', groupId },
    );

    expect(mine.ok && mine.data).toMatchObject({
      memberId: 'u1',
      interests: ['cafe'],
    });
    expect(theirs.ok && theirs.data).toMatchObject({
      memberId: 'u2',
      interests: ['museum', 'park'],
    });
  });

  it('PF-06: the alias is resolved to the correct user ID before querying', async () => {
    const profiles = new InMemoryMemberProfileRepository();
    await profiles.saveInterests('u1', ['cafe']);
    await profiles.saveInterests('u2', ['museum']);
    const findSpy = vi.spyOn(profiles, 'findInterests');

    const { registry, groupId } = await harness(profiles);
    // Caller is u1; the other active member u2 is alias m1 in this request.
    const result = await registry.dispatch(
      'get_profile',
      { member: 'm1' },
      { userId: 'u1', groupId },
    );

    expect(result.ok && result.data).toMatchObject({
      memberId: 'u2',
      interests: ['museum'],
    });
    expect(findSpy).toHaveBeenCalledWith('u2');
    expect(findSpy).not.toHaveBeenCalledWith('u1');
  });

  it('PF-07: an unknown or raw-ID alias is NOT_AUTHORIZED and never queries profiles', async () => {
    const profiles = new InMemoryMemberProfileRepository();
    await profiles.saveInterests('u2', ['museum']);
    const findSpy = vi.spyOn(profiles, 'findInterests');

    const { registry, groupId } = await harness(profiles);

    for (const member of ['m9', 'u2']) {
      const result = await registry.dispatch(
        'get_profile',
        { member },
        { userId: 'u1', groupId },
      );
      expect(result).toMatchObject({ ok: false, code: 'NOT_AUTHORIZED' });
    }

    expect(findSpy).not.toHaveBeenCalled();
  });

  it('PF-08: the HTTP composition supplies MemberProfileRepository (module wiring)', async () => {
    const modulePath = join(
      fileURLToPath(new URL('.', import.meta.url)),
      'agent.module.ts',
    );
    const source = await readFile(modulePath, 'utf8');

    // The production path: ProfileModule provides MEMBER_PROFILE_REPOSITORY,
    // injected into AGENT_LOOP_FOR and passed into buildAgentLoop deps.
    expect(source).toContain('MEMBER_PROFILE_REPOSITORY');
    expect(source).toMatch(/profiles,\s*\n/);
    expect(source).toMatch(/profiles: MemberProfileRepository/);
  });

  it('PF-09: the offline CLI path (no profile repository) yields NO_DATA from get_profile', async () => {
    // Option B (T-A2-F1 principle): the CLI runs from files with synthetic
    // cli-* identities and has no persisted profile store, so it must not
    // report a successful empty interests list. The check-in store is
    // supplied here only to isolate the profile cause of the NO_DATA.
    const { registry, groupId } = await harness(undefined);

    const result = await registry.dispatch(
      'get_profile',
      { member: 'm1' },
      { userId: 'u1', groupId },
    );

    expect(result).toMatchObject({ ok: false, code: 'NO_DATA' });
  });
});
