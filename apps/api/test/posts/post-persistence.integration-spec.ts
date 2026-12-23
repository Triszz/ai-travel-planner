import { randomUUID } from 'node:crypto';

import { PrismaUserRepository } from '../../src/auth/users/prisma-user.repository.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaPostRepository } from '../../src/posts/prisma-post.repository.js';

/**
 * Real PostgreSQL checks for posts, likes and comments.
 *
 * The suite skips when no database is reachable unless REQUIRE_INTEGRATION=1.
 * It creates two users with an `it-s9-` email prefix and removes them (with
 * their cascading posts) at the end.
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

describe.skipIf(prisma === null)(
  'posts persistence (PostgreSQL integration)',
  () => {
    const client = () => prisma as PrismaClient;
    const posts = new PrismaPostRepository(client);
    const users = new PrismaUserRepository(client);
    const suffix = randomUUID();

    let authorId: string;
    let adminId: string;

    const newUser = (kind: string) =>
      users.create({
        email: `it-s9-${kind}-${suffix}@example.com`,
        displayName: kind,
        passwordHash: 'aa:bb',
        accountType: kind === 'business' ? 'BUSINESS' : 'MEMBER',
        adminRole: kind === 'admin' ? 'ADMIN' : 'NONE',
      });

    beforeAll(async () => {
      authorId = (await newUser('business')).id;
      adminId = (await newUser('admin')).id;
    });

    afterAll(async () => {
      const created = await client().user.findMany({
        where: { email: { startsWith: 'it-s9-' } },
        select: { id: true },
      });
      const ids = created.map((user: { id: string }) => user.id);

      await client().post.deleteMany({ where: { authorId: { in: ids } } });
      await client().user.deleteMany({ where: { id: { in: ids } } });
      await client().$disconnect();
    });

    it('PPS-01: a persisted promotional post is pending until an admin approves it', async () => {
      const created = await posts.create({
        kind: 'PROMOTIONAL',
        authorId,
        body: 'Approved promotion',
        status: 'PENDING',
      });

      expect(created.status).toBe('PENDING');
      expect(await posts.findVisible(created.id)).toBeNull();
      expect(
        (
          await posts.listVisible({ limit: 100, offset: 0, viewerId: adminId })
        ).some((post) => post.id === created.id),
      ).toBe(false);

      const decided = await posts.decide({
        postId: created.id,
        status: 'APPROVED',
        reviewerId: adminId,
      });
      expect(decided?.status).toBe('APPROVED');
      expect(await posts.findVisible(created.id)).not.toBeNull();
    });

    it('PPS-02: a business admin cannot approve its own post', async () => {
      const created = await posts.create({
        kind: 'PROMOTIONAL',
        authorId,
        body: 'Self approval attempt',
        status: 'PENDING',
      });

      expect(
        await posts.decide({
          postId: created.id,
          status: 'APPROVED',
          reviewerId: authorId,
        }),
      ).toBeNull();
      expect(await posts.findVisible(created.id)).toBeNull();
    });

    it('PPS-03: concurrent likes leave exactly one database row', async () => {
      const moment = await posts.create({
        kind: 'MOMENT',
        authorId,
        body: 'Like me',
        status: 'VISIBLE',
      });

      await Promise.all(
        Array.from({ length: 10 }, () =>
          posts.like({ postId: moment.id, userId: adminId }),
        ),
      );

      const stored = await client().postLike.findMany({
        where: { postId: moment.id, userId: adminId },
      });
      expect(stored).toHaveLength(1);
      expect(await posts.countLikes(moment.id)).toBe(1);
      expect((await posts.findVisible(moment.id)) !== null).toBe(true);
    });

    it('PPS-04: comments and likes survive a new repository instance', async () => {
      const moment = await posts.create({
        kind: 'MOMENT',
        authorId,
        body: 'Fresh read',
        status: 'VISIBLE',
      });
      const comment = await posts.addComment({
        postId: moment.id,
        authorId,
        body: 'Persisted comment',
      });
      await posts.like({ postId: moment.id, userId: adminId });

      const reading = new PrismaPostRepository(client);
      expect(await reading.countComments(moment.id)).toBe(1);
      expect(await reading.countLikes(moment.id)).toBe(1);
      expect(
        (
          await reading.listComments({
            postId: moment.id,
            limit: 20,
            offset: 0,
          })
        ).map((entry) => entry.id),
      ).toContain(comment.id);
      expect(
        await reading.isLiked({ postId: moment.id, userId: adminId }),
      ).toBe(true);
    });

    it('PPS-05: Vietnamese content survives a fresh repository read', async () => {
      const body = 'Đi chợ ngày cuối tuần, thấy một quán cà phê rất ấm.';
      const moment = await posts.create({
        kind: 'MOMENT',
        authorId,
        body,
        status: 'VISIBLE',
      });
      const commentBody = 'Quán này có bánh mì rất ngon.';
      const comment = await posts.addComment({
        postId: moment.id,
        authorId,
        body: commentBody,
      });
      await posts.like({ postId: moment.id, userId: adminId });

      const reading = new PrismaPostRepository(client);
      const reread = await reading.findVisible(moment.id);
      expect(reread?.body).toBe(body);
      expect(await reading.countComments(moment.id)).toBe(1);
      expect(await reading.countLikes(moment.id)).toBe(1);
      const comments = await reading.listComments({
        postId: moment.id,
        limit: 20,
        offset: 0,
      });
      expect(comments.find((entry) => entry.id === comment.id)?.body).toBe(
        commentBody,
      );
      expect(
        await reading.isLiked({ postId: moment.id, userId: adminId }),
      ).toBe(true);
    });

    it("PPS-06: deleting another author's post or comment is refused", async () => {
      const moment = await posts.create({
        kind: 'MOMENT',
        authorId,
        body: 'Owned by business',
        status: 'VISIBLE',
      });
      const comment = await posts.addComment({
        postId: moment.id,
        authorId,
        body: 'Owned comment',
      });

      expect(await posts.deleteOwnPost(moment.id, adminId)).toBe(false);
      expect(await posts.deleteComment(comment.id, adminId)).toBe(false);
      expect(await posts.deleteComment(comment.id, authorId)).toBe(true);
      expect(await posts.deleteOwnPost(moment.id, authorId)).toBe(true);
    });
  },
);
