import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../../generated/prisma/client.js';

/**
 * Creates the Prisma client used by the application.
 *
 * Prisma 7 requires a driver adapter; the connection string comes from
 * `DATABASE_URL` and is never exposed to the browser.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  const adapter = new PrismaPg({ connectionString });

  return new PrismaClient({ adapter });
}

/**
 * The Prisma repositories take a *client source* rather than a client.
 *
 * The client is therefore only created when a query actually runs, so an
 * application that never touches the place tables (for example the test suite,
 * or a process started without `DATABASE_URL`) still boots normally.
 */
export type PrismaClientSource = () => PrismaClient;

/**
 * Provides the Prisma client, creating it on first use.
 *
 * The client is created lazily so that a process which never touches the
 * database (for example the test suite) does not need a connection string.
 */
export class PrismaClientProvider {
  private client: PrismaClient | null = null;

  /** Returns the shared Prisma client. */
  getClient(): PrismaClient {
    if (this.client === null) {
      const connectionString = process.env.DATABASE_URL;

      if (!connectionString) {
        throw new Error('Missing required configuration: DATABASE_URL');
      }

      this.client = createPrismaClient(connectionString);
    }

    return this.client;
  }

  /**
   * Returns a function that resolves the client on every call.
   *
   * The repositories use this so that they do not force a database connection
   * while the application is still booting.
   */
  getClientSource(): PrismaClientSource {
    return () => this.getClient();
  }

  /** Closes the connection pool. */
  async onModuleDestroy(): Promise<void> {
    if (this.client !== null) {
      await this.client.$disconnect();
      this.client = null;
    }
  }
}
