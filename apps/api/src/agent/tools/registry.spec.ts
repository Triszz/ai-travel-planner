import { describe, expect, it } from 'vitest';

import {
  SEVEN_TOOL_NAMES,
  ToolRegistry,
  ToolRegistryError,
} from './registry.js';

const noop = {
  name: 'get_weather',
  description: 'test tool',
  arguments: { date: { kind: 'string', required: true } } as const,
  parse: () => ({ ok: true as const, value: {} }),
  execute: async () => ({ ok: true as const, data: {} }),
  run: async () => ({ ok: true as const, data: {} }),
};

describe('ToolRegistry', () => {
  it('RG-01: the seven tool names are exactly the contract set', () => {
    expect([...SEVEN_TOOL_NAMES].sort()).toEqual(
      [
        'compute_cost',
        'get_menu',
        'get_profile',
        'get_travel_time',
        'get_weather',
        'search_places',
        'validate_plan',
      ].sort(),
    );
    expect(SEVEN_TOOL_NAMES).toHaveLength(7);
  });

  it('RG-02: rejects a duplicate tool name', () => {
    const registry = new ToolRegistry();

    registry.register(noop);

    expect(() => registry.register(noop)).toThrow(ToolRegistryError);
  });

  it('RG-03: an unknown tool is a structured result, not a throw', async () => {
    const registry = new ToolRegistry();

    expect(
      await registry.dispatch(
        'delete_everything',
        {},
        { userId: 'u1', groupId: null },
      ),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });

  it('RG-04: a missing required tool is reported, not silently omitted', () => {
    const registry = new ToolRegistry();

    registry.register(noop);

    expect(registry.missing()).toHaveLength(6);
    expect(() => registry.assertComplete()).toThrow(ToolRegistryError);
  });

  it('RG-05: a complete registry exposes exactly seven definitions', () => {
    const registry = new ToolRegistry();

    for (const name of SEVEN_TOOL_NAMES) {
      registry.register({ ...noop, name });
    }

    expect(registry.missing()).toEqual([]);
    expect(registry.names()).toHaveLength(7);
    expect(() => registry.assertComplete()).not.toThrow();
  });

  it('RG-06: an eighth tool cannot be registered', () => {
    const registry = new ToolRegistry();

    for (const name of SEVEN_TOOL_NAMES) {
      registry.register({ ...noop, name });
    }

    expect(() =>
      registry.register({ ...noop, name: 'get_secret_data' }),
    ).toThrow(ToolRegistryError);
  });

  it('RG-07: dispatch validates arguments before running the tool', async () => {
    let ran = 0;
    const registry = new ToolRegistry();

    registry.register({
      ...noop,
      parse: () => ({
        ok: false as const,
        code: 'INVALID_ARGUMENTS' as const,
        message: 'bad',
      }),
      execute: async () => {
        ran += 1;

        return { ok: true as const, data: {} };
      },
    });

    expect(
      await registry.dispatch(
        'get_weather',
        { date: 'nope' },
        { userId: 'u1', groupId: null },
      ),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(ran).toBe(0);
  });

  it('RG-08: dispatch parses exactly once and passes the parsed value to execute', async () => {
    const registry = new ToolRegistry();
    let parses = 0;
    let received: unknown = null;

    registry.register({
      ...noop,
      parse: (raw: unknown) => {
        parses += 1;

        return { ok: true as const, value: { stops: raw } };
      },
      execute: async (value) => {
        received = value;

        return { ok: true as const, data: {} };
      },
    });

    await registry.dispatch('get_weather', [{ a: 1 }], {
      userId: 'u1',
      groupId: null,
    });

    expect(parses).toBe(1);
    expect(received).toEqual({ stops: [{ a: 1 }] });
  });

  it('RG-09: an execute that throws becomes a structured result, not a crash', async () => {
    const registry = new ToolRegistry();

    registry.register({
      ...noop,
      execute: async () => {
        throw new Error('boom');
      },
    });

    expect(
      await registry.dispatch(
        'get_weather',
        { date: '2026-12-14' },
        { userId: 'u1', groupId: null },
      ),
    ).toMatchObject({ ok: false, code: 'NO_DATA' });
  });

  it('RG-10: metadata exposes every registered tool with its real schema', () => {
    const registry = new ToolRegistry();

    registry.register(noop);

    const metadata = registry.metadata();

    expect(metadata).toHaveLength(1);
    expect(metadata[0]).toMatchObject({
      name: 'get_weather',
      description: 'test tool',
      arguments: { date: { kind: 'string', required: true } },
    });
  });

  it('RG-11: a parser that throws cannot escape the registry boundary', async () => {
    const registry = new ToolRegistry();

    registry.register({
      ...noop,
      parse: () => {
        throw new Error('parser exploded with internal detail');
      },
    });

    const result = await registry.dispatch(
      'get_weather',
      { date: '2026-12-14' },
      { userId: 'u1', groupId: null },
    );

    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(JSON.stringify(result)).not.toContain('internal detail');
  });
});
