import type { MemberProfileRepository } from './member-profile.repository.js';

/**
 * The in-memory implementation, for unit and E2E tests.
 *
 * It copies on the way in and out, like the other in-memory repositories, so a
 * test cannot mutate stored state through the array it passed or received.
 */
export class InMemoryMemberProfileRepository implements MemberProfileRepository {
  private readonly byUserId = new Map<string, string[]>();

  async findInterests(userId: string): Promise<string[]> {
    return [...(this.byUserId.get(userId) ?? [])];
  }

  async saveInterests(
    userId: string,
    interests: readonly string[],
  ): Promise<void> {
    this.byUserId.set(userId, [...interests]);
  }
}
