import type { Group } from '../../plans/domain/group.js';
import type { GroupMember } from '../../plans/domain/group-member.js';
import {
  BudgetCalculationError,
  calculateBudget,
  type BudgetResult,
} from '../../plans/domain/budget-calculator.js';
import { effectiveCapVnd } from '../../groups/effective-cap.js';
import type { PlaceWithMenu } from '../../places/repositories/place.repository.js';
import {
  buildParticipantAliases,
  resolveParticipantAlias,
  type AliasMember,
  type ParticipantAliases,
} from '../domain/member-aliases.js';
import {
  parseStopsArguments,
  STOPS_SHAPE_HINT,
} from '../domain/stops-arguments.js';
import type { PlanStop } from '../domain/plan-stop.js';
import { defineTool, fail, ok, type ToolResult } from './tool.js';

/**
 * `compute_cost`: the authoritative money calculation.
 *
 * All arithmetic happens in backend code (`calculateBudget`), never in the
 * model. Prices come from the database, not from the model: an item the model
 * names is looked up, and an unknown one is `NOT_FOUND` rather than a guess.
 */

const ARGUMENTS = {
  stops: { kind: 'array', required: true, items: 'any' },
} as const;

export interface CostData extends BudgetResult {
  readonly effectiveCapVnd: number | null;
  readonly groupBudgetVnd: number | null;
  readonly perMember: ReadonlyArray<{
    readonly memberId: string;
    readonly amount: number;
    readonly withinOwnCap: boolean;
    readonly withinEffectiveCap: boolean;
  }>;
}

export interface CostSources {
  readonly findPlace: (placeId: string) => Promise<PlaceWithMenu | null>;
  readonly findMembers: (groupId: string) => Promise<GroupMember[]>;
  readonly findGroup: (groupId: string) => Promise<Group | null>;
  /**
   * The alias map of the caller's authenticated request.
   *
   * Optional for direct callers: without it the map is derived from
   * `findMembers` for the caller's own group, which is the same mapping the
   * composition root supplies (`buildParticipantAliases`). Supplying it keeps
   * the tool on one resolver rather than a second, drifting copy.
   */
  readonly findAliases?: (userId: string) => Promise<ParticipantAliases>;
}

export function computeCostTool(sources: CostSources) {
  return defineTool({
    name: 'compute_cost',
    description: `The authoritative cost of a plan: the total, each participant's amount and cap check, and the group budget check when the request has a group. Prices come from the database. Always use it instead of doing arithmetic yourself. ${STOPS_SHAPE_HINT}`,
    arguments: ARGUMENTS,
    parse(raw: unknown) {
      return parseStopsArguments(raw);
    },
    async execute(
      stops: readonly PlanStop[],
      context,
    ): Promise<ToolResult<CostData>> {
      try {
        // A group request costs the whole group; an individual request has
        // exactly one participant, the caller. Either way the authoritative
        // arithmetic runs here, so the model never has to skip the one tool
        // that owns the money.
        const members =
          context.groupId === null
            ? [
                {
                  groupId: '',
                  userId: context.userId,
                  status: 'active',
                  spendingCapVnd: null,
                },
              ]
            : (await sources.findMembers(context.groupId)).filter(
                (member) => member.status === 'active',
              );

        if (members.length === 0) {
          return fail('NOT_AUTHORIZED', 'The group has no active member.');
        }

        // An individual request has no group, so it has no group budget to
        // check against: `null` is that absence, never an invented limit.
        const group =
          context.groupId === null
            ? null
            : await sources.findGroup(context.groupId);

        if (context.groupId !== null && !group) {
          return fail(
            'NOT_AUTHORIZED',
            'The group of this request does not exist.',
          );
        }

        const memberIds = new Set(members.map((member) => member.userId));

        // D-2 (M3-R4 audit): `for` names **aliases**, not user ids
        // (contract §2.2). The alias map is the request's own, and a raw user
        // id is not a key, so it can never select a member.
        const aliases: ParticipantAliases =
          (await sources.findAliases?.(context.userId)) ??
          buildParticipantAliases(
            context.userId,
            members as readonly AliasMember[],
          );

        const pricedItems: Array<{
          placeId: string;
          itemId: string;
          unitPriceVnd: number;
        }> = [];

        /**
         * The user ids each item charges, in the same order as the stops.
         *
         * Resolved once here so the lookup loop and the schedule it builds
         * cannot disagree about which members an item bills.
         */
        const chargedByItem: string[][][] = [];

        for (const stop of stops) {
          const place = await sources.findPlace(stop.place);

          if (!place) {
            return fail(
              'NOT_FOUND',
              `No place with id ${JSON.stringify(stop.place)}.`,
            );
          }

          const chargedForStop: string[][] = [];

          for (const item of stop.items) {
            const menuItem = place.menuItems.find(
              (entry) => entry.itemId === item.item,
            );

            if (!menuItem) {
              return fail(
                'NOT_FOUND',
                `No menu item ${JSON.stringify(item.item)} at place ${JSON.stringify(stop.place)}.`,
              );
            }

            // `for` omitted means every active member of the request pays,
            // the same default the rule layer uses.
            const named =
              item.for === null ? [...aliases.keys()] : [...item.for];
            const charged: string[] = [];

            for (const alias of named) {
              const userId = resolveParticipantAlias(aliases, alias);

              if (userId === null || !memberIds.has(userId)) {
                return fail(
                  'NOT_AUTHORIZED',
                  `Member ${JSON.stringify(alias)} is not an active participant of this request.`,
                );
              }

              charged.push(userId);
            }

            chargedForStop.push(charged);
            pricedItems.push({
              placeId: stop.place,
              itemId: item.item,
              unitPriceVnd: menuItem.priceVnd,
            });
          }

          chargedByItem.push(chargedForStop);
        }

        const schedule = {
          days: stops.map((stop, stopIndex) => ({
            date: stop.date,
            stops: [
              {
                placeId: stop.place,
                startAt: `${stop.date}T${stop.start}:00+07:00`,
                endAt: `${stop.date}T${stop.end}:00+07:00`,
                selectedItems: stop.items.map((item, itemIndex) => ({
                  itemId: item.item,
                  quantity: item.qty,
                  memberIds: chargedByItem[stopIndex]![itemIndex]!,
                })),
              },
            ],
          })),
        };

        const budget = calculateBudget({
          schedule,
          members: members.map((member) => ({
            memberId: member.userId,
            spendingCapVnd: member.spendingCapVnd,
          })),
          pricedItems,
          groupBudgetVnd: group?.budgetVnd ?? null,
        });

        const effective = effectiveCapVnd(
          members.map((member) => ({
            userId: member.userId,
            role: 'member',
            status: 'active',
            spendingCapVnd: member.spendingCapVnd,
            joinedAt: new Date(0),
          })),
        );

        return ok({
          ...budget,
          effectiveCapVnd: effective,
          groupBudgetVnd: group?.budgetVnd ?? null,
          perMember: budget.memberSpending.map((entry) => {
            const own = members.find(
              (member) => member.userId === entry.memberId,
            );

            return {
              memberId: entry.memberId,
              amount: entry.amount,
              withinOwnCap:
                own?.spendingCapVnd === null ||
                own?.spendingCapVnd === undefined
                  ? true
                  : entry.amount <= own.spendingCapVnd,
              withinEffectiveCap: entry.withinCap,
            };
          }),
        });
      } catch (error) {
        // The calculator's own reason is the only thing that tells the model
        // what to change (an inactive member, a price that is not a whole
        // number, ...). Hiding it behind a generic NO_DATA made a repair
        // impossible: the model could only retry the same call. The code is a
        // fixed enum, so it is safe to show; no id, price or member id is added.
        //
        // Repeating a menu item is not an error: every entry is charged, as in
        // the evaluator, so the message no longer asks for unique items.
        if (error instanceof BudgetCalculationError) {
          return fail(
            'INVALID_ARGUMENTS',
            `The plan cannot be priced: ${error.message}. Check that every participant is active and every menu item has one price.`,
          );
        }

        return fail('NO_DATA', 'The cost data is not available.');
      }
    },
  });
}
