export const MEMBER_PROFILE_REPOSITORY = Symbol('MEMBER_PROFILE_REPOSITORY');

/**
 * A member's stored interest profile.
 *
 * Deliberately not the whole `User`: the agent reads through this interface,
 * so it can only ever receive interests, never a name, an email or a hash.
 */
export interface MemberProfile {
  readonly userId: string;
  readonly interests: readonly string[];
}

/**
 * Persistence of member interest profiles.
 *
 * `findInterests` answers with an empty array for a member who has never saved
 * a profile: "no interests" is the documented empty state, not an error and
 * not a missing row the caller has to handle.
 */
export interface MemberProfileRepository {
  findInterests(userId: string): Promise<string[]>;

  /** Replaces the member's interests. Creates the row on first save. */
  saveInterests(userId: string, interests: readonly string[]): Promise<void>;
}
