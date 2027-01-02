import { describe, expect, it } from 'vitest';

import { SYSTEM_PROMPT_COLLECTION } from './collection-prompt.js';
import {
  COLLECTION_TOOL_NAMES,
  COLLECTION_DISALLOWED_TOOL_NAMES,
  collectionToolMetadata,
  stageScopedToolDispatch,
} from './collection-tools.js';
import { ToolRegistry } from '../tools/registry.js';
import type { ToolContext } from '../tools/tool.js';
import { defineTool } from '../tools/tool.js';

const context: ToolContext = { userId: 'u1', groupId: null };

function buildRegistry() {
  const registry = new ToolRegistry();
  const executions: string[] = [];

  for (const name of [
    'get_profile',
    'search_places',
    'get_menu',
    'get_weather',
    'get_travel_time',
    'compute_cost',
    'validate_plan',
  ] as const) {
    registry.register(
      defineTool({
        name,
        description: `fixture ${name}`,
        arguments: {},
        parse: () => ({ ok: true as const, value: {} }),
        execute: async () => {
          executions.push(name);
          return { ok: true as const, data: { tool: name } };
        },
      }),
    );
  }
  registry.assertComplete();
  return { registry, executions };
}

describe('C3-2 collection prompt and stage-scoped tool enforcement', () => {
  it('prompt states the exact output contract, evidence-only rule, and excludes later stages', () => {
    expect(SYSTEM_PROMPT_COLLECTION).toContain('"candidates"');
    expect(SYSTEM_PROMPT_COLLECTION).toContain('"scores"');
    expect(SYSTEM_PROMPT_COLLECTION).toContain('"reasoning"');
    expect(SYSTEM_PROMPT_COLLECTION).toContain('search_places');
    expect(SYSTEM_PROMPT_COLLECTION).toMatch(/Never fabricate/i);
    expect(SYSTEM_PROMPT_COLLECTION).toMatch(
      /Never compute prices, caps or totals/i,
    );
    expect(SYSTEM_PROMPT_COLLECTION).toMatch(/Do not construct a schedule/i);
    expect(SYSTEM_PROMPT_COLLECTION).not.toMatch(
      /Confirmation 2|POST \/plans|Save/i,
    );
    expect(SYSTEM_PROMPT_COLLECTION).toContain('me, m1');
  });

  it('model-facing metadata exposes only the four collection tools', () => {
    const { registry } = buildRegistry();
    expect(collectionToolMetadata(registry).map((tool) => tool.name)).toEqual(
      [...COLLECTION_TOOL_NAMES].sort(),
    );
    expect(registry.names()).toHaveLength(7);
    expect(registry.metadata()).toHaveLength(7);
  });

  it('allowed collection tools execute through the scoped dispatcher', async () => {
    const { registry, executions } = buildRegistry();
    const scoped = stageScopedToolDispatch(registry);
    const observations: string[] = [];

    for (const name of COLLECTION_TOOL_NAMES) {
      const result = await scoped.dispatch(name, {}, context, (o) =>
        observations.push(o.tool),
      );
      expect(result.ok).toBe(true);
    }

    expect(executions).toEqual([...COLLECTION_TOOL_NAMES]);
    expect(observations).toEqual([...COLLECTION_TOOL_NAMES]);
  });

  it('disallowed tools are rejected before parse or execute, with observer evidence', async () => {
    const { registry, executions } = buildRegistry();
    const scoped = stageScopedToolDispatch(registry);
    let observed: unknown = null;

    for (const name of COLLECTION_DISALLOWED_TOOL_NAMES) {
      const result = await scoped.dispatch(name, {}, context, (o) => {
        observed = o;
      });
      expect(result).toEqual({
        ok: false,
        code: 'INVALID_ARGUMENTS',
        message: expect.stringContaining('not allowed in the collection stage'),
      });
    }

    expect(executions).toEqual([]);
    expect(observed).toEqual({
      tool: 'UNKNOWN_TOOL',
      argumentStructure: 'invalid',
      outputStructure: 'valid',
      outcome: 'error',
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('a throwing observer cannot bypass or alter the allowlist', async () => {
    const { registry, executions } = buildRegistry();
    const scoped = stageScopedToolDispatch(registry);

    const result = await scoped.dispatch('validate_plan', {}, context, () => {
      throw new Error('observer failure');
    });

    expect(result.ok).toBe(false);
    expect(executions).toEqual([]);
  });

  it('legacy ToolRegistry consumers still dispatch all seven tools unchanged', async () => {
    const { registry, executions } = buildRegistry();
    for (const name of COLLECTION_DISALLOWED_TOOL_NAMES) {
      expect((await registry.dispatch(name, {}, context)).ok).toBe(true);
    }
    expect(executions).toEqual([...COLLECTION_DISALLOWED_TOOL_NAMES]);
  });
});
