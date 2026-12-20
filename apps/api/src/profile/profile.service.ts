import type { MemberProfileRepository } from './member-profile.repository.js';
import type { Interest } from './interests.js';

export interface ProfileView {
  readonly interests: readonly Interest[];
}

export interface ProfileServiceDependencies {
  readonly profiles: MemberProfileRepository;
}

/**
 * A member's own interest profile.
 *
 * Every method takes the caller's user id as its first argument and uses it as
 * the only identity: the id comes from the verified token, and there is no
 * path that accepts one from the body or the query. So "read another member's
 * profile" is not an operation this service can express, which is stronger
 * than an authorization check on one.
 */
export class ProfileService {
  constructor(private readonly dependencies: ProfileServiceDependencies) {}

  async get(userId: string): Promise<ProfileView> {
    // The repository answers [] for a member who never saved one: the empty
    // state is a normal answer, so the UI can show it without special-casing.
    const interests = await this.dependencies.profiles.findInterests(userId);

    return { interests: interests as readonly Interest[] };
  }

  async update(
    userId: string,
    input: { readonly interests: readonly Interest[] },
  ): Promise<ProfileView> {
    await this.dependencies.profiles.saveInterests(userId, input.interests);

    // Read back rather than echoing the input: the response then shows what
    // was actually stored, which is what a reload would show.
    return this.get(userId);
  }
}
