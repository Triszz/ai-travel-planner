import { describe, expect, it, vi } from 'vitest';

import type { AccessTokenIssuer } from './access-token-issuer.js';
import { LazyAccessTokenIssuer } from './lazy-access-token.issuer.js';

function createInner() {
  const issue = vi.fn(async (userId: string) => ({
    accessToken: `token-${userId}`,
    expiresIn: 60,
  }));

  return { issuer: { issue } satisfies AccessTokenIssuer, issue };
}

describe('LazyAccessTokenIssuer', () => {
  it('LAZY-01: does not load anything when it is created', () => {
    const load = vi.fn();

    new LazyAccessTokenIssuer(load);

    expect(load).not.toHaveBeenCalled();
  });

  it('LAZY-02: loads on the first issue and passes the call through', async () => {
    const { issuer, issue } = createInner();
    const load = vi.fn(async () => issuer);

    const lazy = new LazyAccessTokenIssuer(load);

    await expect(lazy.issue('u1')).resolves.toEqual({
      accessToken: 'token-u1',
      expiresIn: 60,
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith('u1');
  });

  it('LAZY-03: loads once for many calls, including concurrent ones', async () => {
    const { issuer } = createInner();
    const load = vi.fn(async () => issuer);
    const lazy = new LazyAccessTokenIssuer(load);

    await Promise.all([lazy.issue('a'), lazy.issue('b'), lazy.issue('c')]);
    await lazy.issue('d');

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('LAZY-04: a failed load is reported to the caller and retried on the next call', async () => {
    const { issuer } = createInner();
    const load = vi
      .fn<() => Promise<AccessTokenIssuer>>()
      .mockRejectedValueOnce(new Error('Missing JWT_PRIVATE_KEY'))
      .mockResolvedValue(issuer);
    const lazy = new LazyAccessTokenIssuer(load);

    await expect(lazy.issue('u1')).rejects.toThrow('Missing JWT_PRIVATE_KEY');
    await expect(lazy.issue('u1')).resolves.toHaveProperty('accessToken');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('LAZY-05: warmUp loads the issuer without issuing a token', async () => {
    const { issuer, issue } = createInner();
    const load = vi.fn(async () => issuer);
    const lazy = new LazyAccessTokenIssuer(load);

    await lazy.warmUp();

    expect(load).toHaveBeenCalledTimes(1);
    expect(issue).not.toHaveBeenCalled();
  });

  it('LAZY-06: warmUp rejects when the configuration is invalid, so the server can refuse to start', async () => {
    const lazy = new LazyAccessTokenIssuer(async () => {
      throw new Error('Missing JWT_PRIVATE_KEY');
    });

    await expect(lazy.warmUp()).rejects.toThrow('Missing JWT_PRIVATE_KEY');
  });

  it('LAZY-07: after warmUp, issue does not load again', async () => {
    const { issuer } = createInner();
    const load = vi.fn(async () => issuer);
    const lazy = new LazyAccessTokenIssuer(load);

    await lazy.warmUp();
    await lazy.issue('u1');

    expect(load).toHaveBeenCalledTimes(1);
  });
});
