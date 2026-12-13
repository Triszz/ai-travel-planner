import type { PlaceWithMenu } from '../places/repositories/place.repository.js';
import type { PlaceRepository } from '../places/repositories/place.repository.js';
import {
  calculateBudget,
  type MemberSpending,
} from '../plans/domain/budget-calculator.js';
import type { Schedule } from '../plans/domain/schedule.js';
import type { ParticipantAliases } from '../agent/domain/member-aliases.js';
import type { CliIdentity } from './cli-identity.js';
import {
  requestMemberCaps,
  requestMemberIds,
  type TravelRequest,
} from './requests.js';

/**
 * One line of `plans.jsonl`, in the format `travel-eval/README.md` documents.
 *
 * It is built from the agent's own draft: the stops are the draft's stops, the
 * items are the draft's items, and `perPersonCost` is `calculateBudget`'s own
 * arithmetic over the same schedule the draft describes. Nothing is invented:
 * a draft that cannot be turned into a record is a failed request, never a
 * made-up plan.
 */
export interface PlanRecord {
  readonly requestId: string;
  readonly stops: readonly {
    readonly date: string;
    readonly place: string;
    readonly start: string;
    readonly end: string;
    readonly items: readonly {
      readonly item: string;
      readonly qty: number;
      readonly for: readonly string[];
    }[];
  }[];
  readonly perPersonCost: Readonly<Record<string, number>>;
  readonly toolCalls: number;
  readonly seconds: number;
}

export type PlanRecordResult =
  | { readonly ok: true; readonly plan: PlanRecord }
  | { readonly ok: false; readonly reason: string };

/**
 * How a draft names members.
 *
 * A draft may name a member by an alias (`me`, `m1`, ...) or by the stored user
 * id a tool returned. Both are mapped to the request member id the evaluator
 * expects, through the identity chain of `cli-identity.ts`, so a plan can never
 * name a member the request does not have under a second name.
 */
export function memberNamer(identity: CliIdentity): {
  aliases: ParticipantAliases;
  memberIdByUserId: ReadonlyMap<string, string>;
} {
  return {
    aliases: identity.aliases,
    memberIdByUserId: identity.memberIdByUserId,
  };
}

function resolveMember(
  namer: ReturnType<typeof memberNamer>,
  memberIds: ReadonlySet<string>,
  key: string,
): string | null {
  // An alias resolves to a stored user id, which resolves to a member id.
  const userId = namer.aliases.get(key) ?? key;
  const memberId = namer.memberIdByUserId.get(userId);

  if (memberId !== undefined && memberIds.has(memberId)) {
    return memberId;
  }

  // A draft may already name the member id itself.
  return memberIds.has(key) ? key : null;
}

export async function buildPlanRecord(input: {
  readonly request: TravelRequest;
  readonly identity: CliIdentity;
  readonly schedule: Schedule;
  readonly places: PlaceRepository;
  readonly toolCalls: number;
  readonly seconds: number;
}): Promise<PlanRecordResult> {
  const { request, identity, schedule, places } = input;
  const memberIds = new Set(requestMemberIds(request));
  const namer = memberNamer(identity);

  const stops: PlanRecord['stops'][number][] = [];
  const pricedItems: {
    placeId: string;
    itemId: string;
    unitPriceVnd: number;
  }[] = [];
  const resolvedSchedule: Schedule = { days: [] };

  for (const day of schedule.days) {
    const resolvedStops: Schedule['days'][number]['stops'] = [];

    for (const stop of day.stops) {
      const place: PlaceWithMenu | null = await places.findById(stop.placeId);

      if (!place) {
        return {
          ok: false,
          reason: `the plan uses place ${JSON.stringify(stop.placeId)}, which is not in the data folder`,
        };
      }

      const items: PlanRecord['stops'][number]['items'][number][] = [];
      const resolvedItems: Schedule['days'][number]['stops'][number]['selectedItems'] =
        [];

      for (const item of stop.selectedItems) {
        const menuItem = place.menuItems.find(
          (entry) => entry.itemId === item.itemId,
        );

        if (!menuItem) {
          return {
            ok: false,
            reason: `the plan uses item ${JSON.stringify(item.itemId)}, which is not on the menu of ${place.id}`,
          };
        }

        const resolved: string[] = [];

        for (const key of item.memberIds) {
          const member = resolveMember(namer, memberIds, key);

          if (member === null) {
            return {
              ok: false,
              reason: `the plan names member ${JSON.stringify(key)}, which is not a member of this request`,
            };
          }

          if (!resolved.includes(member)) {
            resolved.push(member);
          }
        }

        if (resolved.length === 0) {
          return {
            ok: false,
            reason: `the plan has item ${JSON.stringify(item.itemId)} with no member, which the evaluator cannot cost`,
          };
        }

        items.push({ item: item.itemId, qty: item.quantity, for: resolved });
        resolvedItems.push({
          itemId: item.itemId,
          quantity: item.quantity,
          memberIds: resolved,
        });

        // The price table is keyed by (place, item): the same dish chosen
        // twice at one stop is two charges in the schedule but one price.
        if (
          !pricedItems.some(
            (entry) =>
              entry.placeId === place.id && entry.itemId === item.itemId,
          )
        ) {
          pricedItems.push({
            placeId: place.id,
            itemId: item.itemId,
            unitPriceVnd: menuItem.priceVnd,
          });
        }
      }

      stops.push({
        date: day.date,
        place: stop.placeId,
        start: stop.startAt.slice(11, 16),
        end: stop.endAt.slice(11, 16),
        items,
      });
      resolvedStops.push({
        placeId: stop.placeId,
        startAt: stop.startAt,
        endAt: stop.endAt,
        selectedItems: resolvedItems,
      });
    }

    resolvedSchedule.days.push({ date: day.date, stops: resolvedStops });
  }

  const caps = requestMemberCaps(request);
  let spending: MemberSpending[];

  try {
    const budget = calculateBudget({
      schedule: resolvedSchedule,
      members: [...memberIds].map((memberId) => ({
        memberId,
        spendingCapVnd: caps.get(memberId) ?? null,
      })),
      pricedItems,
      groupBudgetVnd:
        request.budget.kind === 'group' ? request.budget.total : null,
    });

    spending = [...budget.memberSpending];
  } catch (error) {
    return {
      ok: false,
      reason: `the plan could not be costed (${(error as Error).message})`,
    };
  }

  return {
    ok: true,
    plan: {
      requestId: request.id,
      stops,
      perPersonCost: Object.fromEntries(
        spending.map((entry) => [entry.memberId, entry.amount]),
      ),
      toolCalls: input.toolCalls,
      seconds: input.seconds,
    },
  };
}
