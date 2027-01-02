import { describe, expect, it } from 'vitest';

import type { AgentLimit, AgentLoop } from '../agent/loop/agent-loop.js';
import { systemClock } from '../common/clock.js';
import { InMemoryGroupStore } from '../groups/in-memory-group.store.js';
import { InMemoryPlanningRunRepository } from '../planning-runs/in-memory-planning-run.repository.js';
import {
  createCandidateWorkflowMemoryStore,
  InMemoryBudgetPersistenceRepository,
  InMemoryCandidateItemRepository,
  InMemoryCandidateShortlistRepository,
} from './repositories/in-memory/in-memory-candidate-workflow.repositories.js';
import { ShortlistCollectionService } from './shortlist-collection.service.js';

type Result = Awaited<ReturnType<AgentLoop['run']>>;

const body = {
  prompt: 'A museum day',
  date: '2026-12-14',
  hoursFrom: '09:00',
  hoursTo: '17:00',
  startingPoint: 'p001',
  amountVnd: 1_000_000,
};
const placeIds = Array.from({ length: 8 }, (_, index) => `p00${index + 1}`);

function draftFor(grounded: readonly string[]): Record<string, unknown> {
  return {
    candidates: placeIds.map((placeId) => ({
      placeId,
      scores: { me: 7 },
      reasoning: { me: 'An indoor museum.' },
    })),
    provenance: Object.fromEntries(
      grounded.map((placeId) => [
        placeId,
        { placeId, hash: `hash-${placeId}`, references: [], facts: {} },
      ]),
    ),
  };
}

function harness(results: readonly Partial<Result>[]) {
  const store = createCandidateWorkflowMemoryStore();
  let call = 0;
  const service = new ShortlistCollectionService(
    new InMemoryGroupStore(),
    new InMemoryPlanningRunRepository(),
    async () => {
      const result = results[call++];
      return {
        run: async () => ({
          status: 'failed',
          draft: null,
          warnings: [],
          limitReached: null,
          toolCalls: [],
          repairRounds: 0,
          ...result,
        }),
      } as unknown as AgentLoop;
    },
    undefined,
    { write: () => undefined } as never,
    new InMemoryCandidateShortlistRepository(store),
    new InMemoryCandidateItemRepository(store),
    new InMemoryBudgetPersistenceRepository(store),
    systemClock,
  );
  return { service, store };
}

describe('ShortlistCollectionService failure boundary', () => {
  it.each<[AgentLimit, number, string]>([
    ['REPAIR_ROUNDS', 422, 'SHORTLIST_INVALID'],
    ['TOOL_CALLS', 409, 'SHORTLIST_COLLECTION_FAILED'],
    ['TIMEOUT', 409, 'SHORTLIST_COLLECTION_FAILED'],
    ['SPEND_CAP', 502, 'AGENT_RUN_FAILED'],
    ['LEDGER_REJECTED', 502, 'AGENT_RUN_FAILED'],
    ['WORKER_FENCED', 502, 'AGENT_RUN_FAILED'],
    [null, 502, 'AGENT_RUN_FAILED'],
  ])('maps a run stopped by %s to %i %s', async (limit, status, code) => {
    const { service, store } = harness([{ limitReached: limit }]);

    await expect(service.create('user-1', body)).rejects.toMatchObject({
      status,
      code,
    });
    expect(store.shortlists.size).toBe(0);
    expect(store.items.size).toBe(0);
  });

  it('does not store the draft of a run that did not complete', async () => {
    const { service, store } = harness([
      { status: 'incomplete', draft: draftFor(placeIds) },
    ]);

    await expect(service.create('user-1', body)).rejects.toMatchObject({
      status: 502,
    });
    expect(store.shortlists.size).toBe(0);
  });

  it('keeps the stop reasons of concurrent requests apart', async () => {
    const { service } = harness([
      { limitReached: 'REPAIR_ROUNDS' },
      { limitReached: 'TOOL_CALLS' },
      { limitReached: null },
    ]);

    const outcomes = await Promise.allSettled([
      service.create('user-1', body),
      service.create('user-2', body),
      service.create('user-3', body),
    ]);

    expect(
      outcomes
        .map((outcome) =>
          outcome.status === 'rejected'
            ? (outcome.reason as { status: number }).status
            : 201,
        )
        .sort(),
    ).toEqual([409, 422, 502]);
  });

  it('stores the plain-object provenance of every candidate', async () => {
    const { service, store } = harness([
      { status: 'completed', draft: draftFor(placeIds) },
    ]);

    await service.create('user-1', body);

    expect([...store.items.values()].map((item) => item.provenance)).toEqual(
      placeIds.map((placeId) => ({
        hash: `hash-${placeId}`,
        references: [],
        facts: {},
      })),
    );
  });

  it('rejects a candidate without provenance and stores nothing', async () => {
    const { service, store } = harness([
      { status: 'completed', draft: draftFor(placeIds.slice(1)) },
    ]);

    await expect(service.create('user-1', body)).rejects.toMatchObject({
      status: 422,
      code: 'SHORTLIST_INVALID',
    });
    expect(store.shortlists.size).toBe(0);
  });
});
