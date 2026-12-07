import type { UserDirectory } from '../auth/users/user-directory.js';
import type { Clock } from '../common/clock.js';
import type { GroupStore } from './group.store.js';
import type { InviteStore } from './invite.store.js';

export interface InvitesServiceDependencies {
  groups: GroupStore;
  invites: InviteStore;
  users: UserDirectory;
  clock: Clock;
  /** Makes a new token. Replaced in tests; the default is 32 random bytes. */
  generateToken?: () => string;
}

export interface CreatedInvite {
  inviteId: string;
  token: string;
  expiresAt: string;
}

export interface AcceptedInvite {
  groupId: string;
  member: {
    userId: string;
    displayName: string;
    role: string;
    status: string;
    spendingCapVnd: number | null;
  };
}

export class InvitesService {
  constructor(private readonly dependencies: InvitesServiceDependencies) {}

  async createInvite(
    _userId: string,
    _groupId: string,
    _options: { hasBody: boolean },
  ): Promise<CreatedInvite> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async revokeInvite(
    _userId: string,
    _groupId: string,
    _inviteId: string,
  ): Promise<void> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async acceptInvite(
    _userId: string,
    _token: string,
    _options: { hasBody: boolean },
  ): Promise<AcceptedInvite> {
    void this.dependencies;
    throw new Error('not implemented');
  }
}
