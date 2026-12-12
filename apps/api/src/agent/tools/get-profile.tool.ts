import { effectiveCapVnd } from '../../groups/effective-cap.js';
import type { StoredMember } from '../../groups/group.js';
import type { GroupMember } from '../../plans/domain/group-member.js';
import type { Group } from '../../plans/domain/group.js';
import { parseToolArguments } from '../domain/tool-arguments.js';
import {
  defineTool,
  fail,
  ok,
  type ToolContext,
  type ToolResult,
} from './tool.js';

/**
 * `get_profile`: one participant's budget context, by request-scoped alias.
 *
 * `member` is a participant alias (`me`, `m1`, `m2`, ...) resolved only
 * against the alias map of the caller's own authenticated request
 * (`agent-tools-contract.md` §2.2, §3.1). A raw user id is never an alias
 * key, so it is refused with `NOT_AUTHORIZED`, as is any alias the request
 * does not know. Identity itself always comes from the session context:
 * the caller must be an active member (group) and `me` always resolves to
 * the caller.
 *
 * Only member ids, caps and budget amounts are returned. A name, an email
 * or a password hash is never read, so it cannot leak into a prompt.
 */

const ARGUMENTS = {
  member: { kind: 'string', required: true },
} as const;

export interface ProfileData {
  readonly requestId: string;
  readonly memberId: string;
  readonly budgetKind: 'individual' | 'group';
  /** Individual requests only; null when no amount is configured. */
  readonly amountVnd?: number | null;
  readonly groupTotalVnd?: number;
  readonly spendingCapVnd: number | null;
  readonly effectiveCapVnd: number | null;
  readonly interests: readonly string[];
  readonly visitedPlaceIds: readonly string[];
}

export type ParticipantAliases = ReadonlyMap<string, string>;

export interface ProfileSources {
  readonly findGroup: (groupId: string) => Promise<Group | null>;
  readonly findMember: (
    groupId: string,
    userId: string,
  ) => Promise<GroupMember | null>;
  readonly findMembers: (groupId: string) => Promise<GroupMember[]>;
  readonly findInterests: (userId: string) => Promise<string[]>;
  readonly findVisitedPlaces: (userId: string) => Promise<string[]>;
  /**
   * The alias map of the caller's authenticated request, keyed by alias
   * (`me` for the caller, `m1`/`m2`/… for the other participants).
   * Optional for direct callers: without it only `me` (the session user)
   * resolves.
   */
  readonly findAliases?: (userId: string) => Promise<ParticipantAliases>;
  /**
   * The configured individual amount of this request.
   *
   * Takes the tool context because the amount is a property of the *request*,
   * not of the process: two requests of the same user may carry different
   * amounts. `null` means no amount is configured, which is different from an
   * amount of zero.
   */
  readonly findIndividualAmountVnd?: (
    context: ToolContext,
  ) => Promise<number | null>;
}

function toStoredMember(member: GroupMember): StoredMember {
  return {
    userId: member.userId,
    role: 'member',
    status: member.status,
    spendingCapVnd: member.spendingCapVnd,
    joinedAt: new Date(0),
  };
}

export function getProfileTool(sources: ProfileSources) {
  return defineTool({
    name: 'get_profile',
    description:
      'One participant\'s budget context by request alias: call with member "me" for the caller, or a participant alias (m1, m2, ...) from this request. Returns the group total or individual amount, that member\'s spending cap, the effective cap, interests and visited place ids. A raw user id is never accepted.',
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      return parseToolArguments(raw, ARGUMENTS);
    },
    async execute(
      parsed: Readonly<Record<string, unknown>>,
      context,
    ): Promise<ToolResult<ProfileData>> {
      try {
        const alias = parsed.member as string;
        const aliases: ParticipantAliases =
          (await sources.findAliases?.(context.userId)) ?? new Map();

        // `me` is defined by the session, never by a model-supplied map.
        const targetUserId =
          alias === 'me' ? context.userId : aliases.get(alias);

        if (targetUserId === undefined) {
          return fail(
            'NOT_AUTHORIZED',
            'The member alias is not a participant of this request.',
          );
        }

        const interests = (await sources.findInterests(targetUserId)) ?? [];
        const visitedPlaceIds =
          (await sources.findVisitedPlaces(targetUserId)) ?? [];
        const requestId = context.requestId ?? '';

        if (context.groupId === null) {
          return ok({
            requestId,
            memberId: targetUserId,
            budgetKind: 'individual',
            amountVnd:
              (await sources.findIndividualAmountVnd?.(context)) ?? null,
            spendingCapVnd: null,
            effectiveCapVnd: null,
            interests: [...interests],
            visitedPlaceIds: [...visitedPlaceIds],
          });
        }

        const group = await sources.findGroup(context.groupId);

        if (!group) {
          return fail(
            'NOT_AUTHORIZED',
            'The group of this request does not exist.',
          );
        }

        const caller = await sources.findMember(
          context.groupId,
          context.userId,
        );

        if (!caller || caller.status !== 'active') {
          return fail(
            'NOT_AUTHORIZED',
            'Only an active member of the group can read its profile.',
          );
        }

        const members = await sources.findMembers(context.groupId);
        const active = members.filter((entry) => entry.status === 'active');
        const target =
          active.find((entry) => entry.userId === targetUserId) ??
          (await sources.findMember(context.groupId, targetUserId));

        if (!target || target.status !== 'active') {
          return fail(
            'NOT_AUTHORIZED',
            'The member alias is not an active participant of this request.',
          );
        }

        return ok({
          requestId,
          memberId: targetUserId,
          budgetKind: 'group',
          groupTotalVnd: group.budgetVnd,
          spendingCapVnd: target.spendingCapVnd,
          effectiveCapVnd: effectiveCapVnd(active.map(toStoredMember)),
          interests: [...interests],
          visitedPlaceIds: [...visitedPlaceIds],
        });
      } catch {
        return fail('NO_DATA', 'The profile data is not available.');
      }
    },
  });
}
