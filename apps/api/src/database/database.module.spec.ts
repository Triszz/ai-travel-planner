import { Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { DatabaseModule } from './database.module.js';

@Injectable()
class FirstConsumer {
  constructor(
    @Inject(PrismaClientProvider) readonly provider: PrismaClientProvider,
  ) {}
}

@Injectable()
class SecondConsumer {
  constructor(
    @Inject(PrismaClientProvider) readonly provider: PrismaClientProvider,
  ) {}
}

@Module({
  imports: [DatabaseModule],
  providers: [FirstConsumer],
  exports: [FirstConsumer],
})
class FirstModule {}

@Module({
  imports: [DatabaseModule],
  providers: [SecondConsumer],
  exports: [SecondConsumer],
})
class SecondModule {}

describe('DatabaseModule', () => {
  it('DB-01: two modules that import it share one PrismaClientProvider (one connection pool)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FirstModule, SecondModule],
    }).compile();

    try {
      expect(moduleRef.get(FirstConsumer).provider).toBe(
        moduleRef.get(SecondConsumer).provider,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('DB-02: booting does not need DATABASE_URL or a connection', async () => {
    const previous = process.env.DATABASE_URL;

    delete process.env.DATABASE_URL;

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [DatabaseModule],
      }).compile();

      await expect(moduleRef.close()).resolves.toBeUndefined();
    } finally {
      if (previous !== undefined) {
        process.env.DATABASE_URL = previous;
      }
    }
  });
});
