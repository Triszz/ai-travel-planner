import { Module } from '@nestjs/common';

import { PrismaClientProvider } from '../places/repositories/prisma-client.js';

/**
 * Owns the one Prisma client (and connection pool) of the application.
 *
 * Every module that talks to PostgreSQL imports this module instead of
 * providing its own `PrismaClientProvider`, so there is a single pool.
 * The client is still created on first use, so a process without
 * `DATABASE_URL` boots normally.
 */
@Module({
  providers: [PrismaClientProvider],
  exports: [PrismaClientProvider],
})
export class DatabaseModule {}
