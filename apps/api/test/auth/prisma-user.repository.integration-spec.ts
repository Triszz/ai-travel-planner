import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import { EmailAlreadyExistsError } from '../../src/auth/users/user.repository.js';

/**
 * The user repository against a real PostgreSQL database.
 *
 * Skipped when `DATABASE_URL` is not set or the database cannot be reached,
 * so the ordinary test run never depends on Docker. To run it:
 *
 * ```
 * docker compose up -d
 * npm run test:integration --workspace=api
 * ```
 *
 * The migrations must be applied (`npm run prisma:migrate --workspace=api`).
 * Every user the test creates has an email that starts with `it-user-`, and
 * they are all deleted at the end.
 */

const connectionString = process.env.DATABASE_URL;

async function createClient(): Promise<PrismaClient | null> {
  if (!connectionString) {
    return null;
  }

  try {
    const { createPrismaClient } =
      await import('../../src/places/repositories/prisma-client.js');
    const prisma = createPrismaClient(connectionString);

    await prisma.$queryRaw`SELECT 1`;

    return prisma;
  } catch {
    return null;
  }
}

const prisma = await createClient();

function uniqueEmail() {
  return `it-user-${randomUUID()}@example.com`;
}

describe.skipIf(prisma === null)(
  'PrismaUserRepository (PostgreSQL integration)',
  () => {
    const repository = new PrismaUserRepository(() => prisma as PrismaClient);

    afterAll(async () => {
      await prisma?.user.deleteMany({
        where: { email: { startsWith: 'it-user-' } },
      });
      await prisma?.$disconnect();
    });

    function newUser(email = uniqueEmail()) {
      return { email, displayName: 'Integration User', passwordHash: 'aa:bb' };
    }

    it('PRI-01: create stores the user and returns a generated UUID and a date', async () => {
      const user = await repository.create(newUser());

      expect(user.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(user.createdAt).toBeInstanceOf(Date);
    });

    it('PRI-02: findByEmail returns exactly what was stored, including the hash', async () => {
      const input = newUser();
      const created = await repository.create(input);

      await expect(repository.findByEmail(input.email)).resolves.toEqual(
        created,
      );
      expect(created.passwordHash).toBe('aa:bb');
    });

    it('PRI-03: findByEmail returns null for an unknown email', async () => {
      await expect(repository.findByEmail(uniqueEmail())).resolves.toBe(null);
    });

    it('PRI-04: a second user with the same email is an EmailAlreadyExistsError', async () => {
      const input = newUser();
      await repository.create(input);

      await expect(repository.create(input)).rejects.toBeInstanceOf(
        EmailAlreadyExistsError,
      );
    });

    it('PRI-05: two registrations of one email at the same time: exactly one wins', async () => {
      const input = newUser();

      const results = await Promise.allSettled([
        repository.create(input),
        repository.create(input),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(EmailAlreadyExistsError);
    });

    it('PRI-07: findByIds returns the users with those ids and skips unknown ones', async () => {
      const first = await repository.create(newUser());
      const second = await repository.create(newUser());

      const found = await repository.findByIds([
        first.id,
        second.id,
        randomUUID(),
      ]);

      expect(found.map((user) => user.id).sort()).toEqual(
        [first.id, second.id].sort(),
      );
    });

    it('PRI-06: users are kept after the repository object is recreated (they live in the database)', async () => {
      const input = newUser();
      const created = await repository.create(input);

      const another = new PrismaUserRepository(() => prisma as PrismaClient);

      await expect(another.findByEmail(input.email)).resolves.toEqual(created);
    });
  },
);
