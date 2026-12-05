import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { describe, expect, it } from 'vitest';

import { configureApp } from '../../src/configure-app.js';
import { PlacesModule } from '../../src/places/places.module.js';

/**
 * The application must boot without a database.
 *
 * The API is started in environments that have no database (the ordinary test
 * suite, a lint run, a static analysis run). The place repositories resolve
 * the Prisma client lazily, so a missing `DATABASE_URL` must not prevent the
 * application from starting. Only an endpoint that actually reads the place
 * tables may fail, and it must fail with a clear error.
 */
describe('Application bootstrap without a database', () => {
  it('boots the places module without a connection string', async () => {
    const previous = process.env.DATABASE_URL;

    delete process.env.DATABASE_URL;

    const moduleFixture = await Test.createTestingModule({
      imports: [PlacesModule],
    }).compile();

    const app: INestApplication<App> = moduleFixture.createNestApplication();

    configureApp(app);

    try {
      await app.init();

      expect(app).toBeDefined();
    } finally {
      await app.close();

      if (previous === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previous;
      }
    }
  });
});
