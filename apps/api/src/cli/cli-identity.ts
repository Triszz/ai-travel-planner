import {
  buildParticipantAliases,
  type ParticipantAliases,
} from '../agent/domain/member-aliases.js';
import { requestMemberIds, type TravelRequest } from './requests.js';

/**
 * The identity of one CLI request.
 *
 * A CLI run has no session, so identity comes from the request fixture. The
 * stored user id is derived from the request (`cli-<requestId>-<memberId>`)
 * rather than being the member id itself: the agent's aliases are `me`, `m1`,
 * `m2`, ... (contract §2.2), and the dev set names its members `m1`, `m2`, ...
 * too. Using the member id as the user id would make the alias `m2` and the
 * member `m2` two different people, and a plan could silently charge the
 * wrong member. The synthetic id keeps the two vocabularies apart, and the
 * alias → user id → request member id chain is the only way back.
 */
export interface CliIdentity {
  /** The stored user id of the caller (the first member of the request). */
  readonly callerUserId: string;
  /** Stored user id → the member id the evaluator expects. */
  readonly memberIdByUserId: ReadonlyMap<string, string>;
  /** Alias (`me`, `m1`, ...) → the member id the evaluator expects. */
  readonly memberIdByAlias: ReadonlyMap<string, string>;
  /** The alias map the tools resolve against. */
  readonly aliases: ParticipantAliases;
}

export function cliUserId(requestId: string, memberId: string): string {
  return `cli-${requestId}-${memberId}`;
}

export function cliIdentity(request: TravelRequest): CliIdentity {
  const memberIds = requestMemberIds(request);
  const callerMemberId = memberIds[0]!;
  const callerUserId = cliUserId(request.id, callerMemberId);

  const memberIdByUserId = new Map<string, string>(
    memberIds.map((memberId) => [cliUserId(request.id, memberId), memberId]),
  );

  const aliases = buildParticipantAliases(
    callerUserId,
    [...memberIdByUserId.keys()].map((userId) => ({
      userId,
      status: 'active',
    })),
  );

  const memberIdByAlias = new Map<string, string>();

  for (const [alias, userId] of aliases) {
    const memberId = memberIdByUserId.get(userId);

    if (memberId !== undefined) {
      memberIdByAlias.set(alias, memberId);
    }
  }

  return { callerUserId, memberIdByUserId, memberIdByAlias, aliases };
}

/** The alias → member line of the prompt, so the model never has to guess. */
export function describeParticipants(identity: CliIdentity): string {
  return [...identity.memberIdByAlias]
    .map(([alias, memberId]) => `${alias} is request member ${memberId}`)
    .join(', ');
}
