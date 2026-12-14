import { ProblemDetailsException } from '../../common/http/problem-details.exception.js';
import type { MemberRole, StoredMember } from '../../groups/group.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { PlanningRunInput } from './planning-run.request.js';

/**
 * The verified context of one authenticated planning run.
 *
 * Every field is either the user's own validated planning intent (the date,
 * the hours window, the starting point, an optional individual amount) or a
 * server-derived fact about the caller (the authenticated user, and the group
 * they are an active member of, with its role, total budget and member caps).
 *
 * Nothing in it comes from a request body as an authority:
 *
 * - `userId` is the verified token's subject.
 * - `groupId` is a body selector, but it is only kept after the group is found
 *   **and** the caller is an active member of it in the persisted store.
 * - `memberRole`, `groupTotalBudgetVnd` and the member caps are read from the
 *   group store, never from the caller.
 *
 * The whole object is built once, at the HTTP boundary, and then passed down.
 * Later layers therefore never re-read a raw request value to decide who the
 * caller is or what they may spend.
 */
export interface TrustedMember {
  readonly userId: string;
  readonly role: MemberRole;
  readonly spendingCapVnd: number | null;
}

export interface TrustedPlanningContext {
  /** The authenticated caller, from the verified access token. */
  readonly userId: string;
  /** The verified group, or null for an individual request. */
  readonly groupId: string | null;
  /** The caller's own role in that group, from the database. */
  readonly memberRole: MemberRole | null;
  /** The group's persisted total budget, in VND. */
  readonly groupTotalBudgetVnd: number | null;
  /** The group's active members, with their persisted caps. */
  readonly members: readonly TrustedMember[];
  /** The caller's own persisted spending cap, if they set one. */
  readonly memberSpendingCapVnd: number | null;
  /** The trip date, and the same value as a one-element list. */
  readonly date: string;
  readonly dates: readonly string[];
  /** The requested window, Vietnam local time. */
  readonly hoursFrom: string;
  readonly hoursTo: string;
  /** The place id every day starts from. */
  readonly startingPoint: string;
  /** An individual request's own amount, when one was given. */
  readonly amountVnd: number | null;
}

function groupNotFound(): ProblemDetailsException {
  // The same answer for "no such group" and "not an active member", so
  // membership of a group cannot be probed.
  return new ProblemDetailsException({
    status: 404,
    type: 'group-not-found',
    code: 'GROUP_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested group was not found.',
  });
}

function toTrustedMember(member: StoredMember): TrustedMember {
  return {
    userId: member.userId,
    role: member.role,
    spendingCapVnd: member.spendingCapVnd,
  };
}

/**
 * Derives the trusted context of a run from the session, the store and the
 * validated request.
 *
 * It is the only place that decides which group a run belongs to. A run for a
 * group the caller is not an active member of is refused before the agent is
 * built, so no tool can ever see another group's data.
 */
export class TrustedRequestContextBuilder {
  constructor(private readonly groups: GroupStore) {}

  async build(
    userId: string,
    input: PlanningRunInput,
  ): Promise<TrustedPlanningContext> {
    const base = {
      userId,
      date: input.date,
      dates: [input.date],
      hoursFrom: input.hoursFrom,
      hoursTo: input.hoursTo,
      startingPoint: input.startingPoint,
    };

    if (input.groupId === null) {
      return {
        ...base,
        groupId: null,
        memberRole: null,
        groupTotalBudgetVnd: null,
        members: [{ userId, role: 'member', spendingCapVnd: null }],
        memberSpendingCapVnd: null,
        amountVnd: input.amountVnd,
      };
    }

    const group = await this.groups.findById(input.groupId);

    const caller = group?.members.find(
      (entry) => entry.userId === userId && entry.status === 'active',
    );

    if (!group || !caller) {
      throw groupNotFound();
    }

    const active = group.members.filter((entry) => entry.status === 'active');

    return {
      ...base,
      groupId: group.id,
      memberRole: caller.role,
      groupTotalBudgetVnd: group.totalBudgetVnd,
      members: active.map(toTrustedMember),
      memberSpendingCapVnd: caller.spendingCapVnd,
      // A group request is limited by the group's own budget, never by an
      // individual amount the caller could name.
      amountVnd: null,
    };
  }
}
