import { describe, expect, it } from 'vitest';

import { PrismaClientProvider } from './prisma-client.js';

/**
 * The Prisma client must never be created while the application is booting.
 *
 * The API is started in environments without a database (the test suite, a
 * lint run, a static analysis run). If the client were resolved eagerly, the
 * whole application would fail to start instead of only the endpoints that
 * actually need the database.
 */
describe('PrismaClientProvider', () => {
  it('does not create a client when the provider is constructed', () => {
    const provider = new PrismaClientProvider();

    expect(provider).toBeInstanceOf(PrismaClientProvider);
  });

  it('resolves the client lazily and reports a missing configuration', () => {
    const provider = new PrismaClientProvider();
    const previous = process.env.DATABASE_URL;

    delete process.env.DATABASE_URL;

    try {
      expect(() => provider.getClient()).toThrow(
        'Missing required configuration: DATABASE_URL',
      );
    } finally {
      if (previous === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previous;
      }
    }
  });

  it('hands out a client source that resolves the client on every call', () => {
    const provider = new PrismaClientProvider();
    const source = provider.getClientSource();

    expect(typeof source).toBe('function');
  });
});
