import type { PrismaClientSource } from '../places/repositories/prisma-client.js';
import type { MemberProfileRepository } from './member-profile.repository.js';

/**
 * The PostgreSQL implementation of the member profile repository.
 *
 * One row per member, keyed by the user id, so a save is an upsert and two
 * concurrent saves of one member cannot create two profiles. The row holds
 * interests only; nothing here reads or writes `User`.
 */
export class PrismaMemberProfileRepository implements MemberProfileRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async findInterests(userId: string): Promise<string[]> {
    const row = await this.clientSource().memberProfile.findUnique({
      where: { userId },
    });

    // No row is the empty state, not an error: the member simply has not set
    // any interests yet.
    return row ? [...row.interests] : [];
  }

  async saveInterests(
    userId: string,
    interests: readonly string[],
  ): Promise<void> {
    await this.clientSource().memberProfile.upsert({
      where: { userId },
      create: { userId, interests: [...interests] },
      update: { interests: [...interests] },
    });
  }
}
