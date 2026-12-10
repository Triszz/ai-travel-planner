import { randomBytes } from 'node:crypto';

import type { UserDirectory } from '../auth/users/user-directory.js';
import type { Clock } from '../common/clock.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { StoredMember } from './group.js';
import type { GroupStore } from './group.store.js';
import { invalidBody } from './groups.validation.js';
import { hashInviteToken, INVITE_TTL_MS } from './invite.js';
import type { InviteStore } from './invite.store.js';
import { isInviteId, isInviteToken } from './invites.validation.js';
import { requireActiveMember } from './membership.js';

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
  /** Shown once. Only its hash is stored. */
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

const UNKNOWN_DISPLAY_NAME = 'Unknown user';

function ownerOnly(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 403,
    type: 'owner-only',
    code: 'OWNER_ONLY',
    title: 'Forbidden',
    detail: 'Only the owner of the group can do this.',
  });
}

/** One answer for an unknown, expired, revoked or malformed invite. */
export function inviteNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'invite-not-found',
    code: 'INVITE_NOT_FOUND',
    title: 'Not Found',
    detail: 'The invite does not exist, has expired or was revoked.',
  });
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export class InvitesService {
  constructor(private readonly dependencies: InvitesServiceDependencies) {}

  /** Order of checks: member (404), owner (403), body (400). */
  async createInvite(
    userId: string,
    groupId: string,
    options: { hasBody: boolean },
  ): Promise<CreatedInvite> {
    const {
      groups,
      invites,
      clock,
      generateToken = newToken,
    } = this.dependencies;
    const { member } = await requireActiveMember(groups, userId, groupId);

    if (member.role !== 'owner') {
      throw ownerOnly();
    }

    if (options.hasBody) {
      throw invalidBody('This request must not have a body.');
    }

    const token = generateToken();
    const invite = await invites.create({
      groupId,
      tokenHash: hashInviteToken(token),
      expiresAt: new Date(clock.now().getTime() + INVITE_TTL_MS),
    });

    return {
      inviteId: invite.id,
      token,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  /** Order of checks: member (404), owner (403), invite belongs to the group (404). */
  async revokeInvite(
    userId: string,
    groupId: string,
    inviteId: string,
  ): Promise<void> {
    const { groups, invites, clock } = this.dependencies;
    const { member } = await requireActiveMember(groups, userId, groupId);

    if (member.role !== 'owner') {
      throw ownerOnly();
    }

    if (!isInviteId(inviteId)) {
      throw inviteNotFound();
    }

    const invite = await invites.findById(inviteId);

    if (!invite || invite.groupId !== groupId) {
      throw inviteNotFound();
    }

    await invites.revoke(inviteId, clock.now());
  }

  /** Order of checks: invite (404), body (400). */
  async acceptInvite(
    userId: string,
    token: string,
    options: { hasBody: boolean },
  ): Promise<AcceptedInvite> {
    const { groups, invites, clock } = this.dependencies;

    if (!isInviteToken(token)) {
      throw inviteNotFound();
    }

    const invite = await invites.findByTokenHash(hashInviteToken(token));

    if (
      !invite ||
      invite.revokedAt !== null ||
      clock.now().getTime() >= invite.expiresAt.getTime()
    ) {
      throw inviteNotFound();
    }

    if (options.hasBody) {
      throw invalidBody('This request must not have a body.');
    }

    // Creates the member, or makes a member who left active again with the
    // same role and cap. Accepting twice changes nothing.
    //
    // The join is conditional on the invite in ONE atomic step (the store
    // locks the invite row): a revocation that committed first is seen here,
    // so its `204` really does stop later accepts. A second read of the
    // invite alone could not give that guarantee, because a revoke could
    // still slip in between the read and the write.
    const member = await groups.joinGroupThroughInvite(
      invite.id,
      invite.groupId,
      userId,
      clock.now(),
    );

    if (member === null) {
      throw inviteNotFound();
    }

    return {
      groupId: invite.groupId,
      member: await this.toMemberView(member),
    };
  }

  private async toMemberView(member: StoredMember) {
    const [user] = await this.dependencies.users.findByIds([member.userId]);

    return {
      userId: member.userId,
      displayName: user?.displayName ?? UNKNOWN_DISPLAY_NAME,
      role: member.role,
      status: member.status,
      spendingCapVnd: member.spendingCapVnd,
    };
  }
}
