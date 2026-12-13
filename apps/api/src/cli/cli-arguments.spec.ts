import { describe, expect, it } from 'vitest';

import { parseCliArguments } from './cli-arguments.js';

describe('CLI arguments', () => {
  it('CA-01: the three required flags are parsed', () => {
    const parsed = parseCliArguments([
      '--data',
      'data',
      '--requests',
      'req.jsonl',
      '--out',
      'run',
    ]);

    expect(parsed).toEqual({
      ok: true,
      options: {
        dataDir: 'data',
        requestsPath: 'req.jsonl',
        outDir: 'run',
        limit: null,
      },
    });
  });

  it('CA-02: --limit keeps only the first n requests', () => {
    const parsed = parseCliArguments([
      '--data',
      'data',
      '--requests',
      'req.jsonl',
      '--out',
      'run',
      '--limit',
      '2',
    ]);

    expect(parsed.ok && parsed.options.limit).toBe(2);
  });

  it('CA-03: a missing data folder flag is an error', () => {
    const parsed = parseCliArguments([
      '--requests',
      'req.jsonl',
      '--out',
      'run',
    ]);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.message).toContain('"--data"');
  });

  it('CA-04: a missing requests file flag is an error', () => {
    const parsed = parseCliArguments(['--data', 'data', '--out', 'run']);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.message).toContain('"--requests"');
  });

  it('CA-05: a missing output directory flag is an error', () => {
    const parsed = parseCliArguments(['--data', 'data', '--requests', 'r']);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.message).toContain('"--out"');
  });

  it('CA-06: an unknown flag is rejected, never ignored', () => {
    const parsed = parseCliArguments([
      '--data',
      'data',
      '--requests',
      'r',
      '--out',
      'o',
      '--verbose',
    ]);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.message).toContain('--verbose');
  });

  it('CA-07: a flag without a value is an error', () => {
    const parsed = parseCliArguments([
      '--data',
      '--requests',
      'r',
      '--out',
      'o',
    ]);

    expect(parsed.ok).toBe(false);
  });

  it('CA-08: a repeated flag is an error', () => {
    const parsed = parseCliArguments([
      '--data',
      'a',
      '--data',
      'b',
      '--requests',
      'r',
      '--out',
      'o',
    ]);

    expect(parsed.ok).toBe(false);
  });

  it('CA-09: a non-numeric limit is an error', () => {
    const parsed = parseCliArguments([
      '--data',
      'd',
      '--requests',
      'r',
      '--out',
      'o',
      '--limit',
      'two',
    ]);

    expect(parsed.ok).toBe(false);
  });
});
