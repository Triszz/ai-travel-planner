import type {
  Plan,
  PlanMode,
  PlanStatus,
  PlanTripContext,
} from '../../domain/plan.js';
import type { PlanRevision } from '../../domain/plan-revision.js';
import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type { PlanRepository } from '../plan.repository.js';
import { ShortlistBindingError } from '../plan.repository.js';

const PLAN_STATUSES: readonly PlanStatus[] = [
  'draft',
  'published',
  'archived',
  'deleted',
];

const PLAN_MODES: readonly PlanMode[] = ['agent', 'manual'];

/**
 * Narrows the stored status string to the domain's own vocabulary.
 *
 * `status` is a plain string column, so an unknown value is an error here
 * rather than a silently accepted default.
 */
function toStatus(value: string): PlanStatus {
  const status = PLAN_STATUSES.find((candidate) => candidate === value);

  if (status === undefined) {
    throw new Error(`Unexpected plan status in the database: ${value}`);
  }

  return status;
}

interface PlanRow {
  id: string;
  ownerId: string;
  groupId: string | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number;
  status: string;
  tripDate: string | null;
  hoursFrom: string | null;
  hoursTo: string | null;
  startingPoint: string | null;
  requestId: string | null;
  mode: string | null;
  shortlistRunId: string | null;
}

/**
 * The stored trip context, or null when the plan has none.
 *
 * All four columns are written together or not at all, so a half-filled row is
 * an error, not a plan with a partial window: a starting point without its
 * hours would silently drop the first travel leg.
 */
function toTrip(row: PlanRow): PlanTripContext | null {
  const { tripDate, hoursFrom, hoursTo, startingPoint } = row;
  const filled = [tripDate, hoursFrom, hoursTo, startingPoint].filter(
    (value) => value !== null,
  ).length;

  if (filled === 0) {
    return null;
  }

  if (filled !== 4) {
    throw new Error(
      `Plan ${row.id} has an incomplete trip context in the database.`,
    );
  }

  return {
    date: tripDate!,
    hoursFrom: hoursFrom!,
    hoursTo: hoursTo!,
    startingPoint: startingPoint!,
  };
}

function toMode(value: string | null): PlanMode | null {
  if (value === null) {
    return null;
  }

  const mode = PLAN_MODES.find((candidate) => candidate === value);

  if (mode === undefined) {
    throw new Error(`Unexpected plan mode in the database: ${value}`);
  }

  return mode;
}

/**
 * Maps a row to the domain plan.
 *
 * A plan without a current revision is an unfinished draft write, not a
 * readable plan: it is reported as absent, so no caller can act on it.
 */
function toPlan(row: PlanRow): Plan | null {
  if (row.currentRevisionId === null) {
    return null;
  }

  const trip = toTrip(row);
  const mode = toMode(row.mode);

  return {
    id: row.id,
    ownerId: row.ownerId,
    groupId: row.groupId,
    currentRevisionId: row.currentRevisionId,
    currentRevisionNumber: row.currentRevisionNumber,
    status: toStatus(row.status),
    // Omitted when the plan has no trip context, so a plan round-trips to the
    // same value it was written as (the field is optional, absent means none).
    ...(trip === null ? {} : { trip }),
    // Same rule for the lifecycle identity: absent means "not measured".
    ...(row.requestId === null ? {} : { requestId: row.requestId }),
    ...(mode === null ? {} : { mode }),
    ...(row.shortlistRunId === null
      ? {}
      : { shortlistRunId: row.shortlistRunId }),
  };
}

/**
 * Signals that a concurrent edit already moved the plan to a newer revision.
 *
 * It exists only to roll the transaction back: returning normally would commit
 * the revision inserted inside it.
 */
class StaleRevisionError extends Error {}

export class PrismaPlanRepository implements PlanRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async findById(planId: string): Promise<Plan | null> {
    const row = await this.clientSource().plan.findUnique({
      where: { id: planId },
    });

    return row ? toPlan(row) : null;
  }

  async findByRequestId(requestId: string): Promise<Plan | null> {
    // `requestId` is unique, so this is at most one row.
    const row = await this.clientSource().plan.findUnique({
      where: { requestId },
    });

    return row ? toPlan(row) : null;
  }

  /**
   * Writes the plan and its first revision in one transaction.
   *
   * The revision needs the plan row (foreign key) and the plan points back at
   * the revision, so the plan is inserted without a current revision, the
   * revision is inserted, and the pointer is set inside the same transaction.
   * A failure at any step rolls the whole draft back.
   */
  async createWithFirstRevision(
    plan: Plan,
    revision: PlanRevision,
  ): Promise<void> {
    await this.clientSource().$transaction(async (tx) => {
      if (plan.shortlistRunId !== undefined && plan.shortlistRunId !== null) {
        const shortlist = await tx.candidateShortlist.findUnique({
          where: { runId: plan.shortlistRunId },
          select: {
            ownerId: true,
            groupId: true,
            status: true,
            confirmedBy: true,
            confirmedAt: true,
          },
        });

        if (
          shortlist === null ||
          shortlist.ownerId !== plan.ownerId ||
          shortlist.groupId !== plan.groupId
        ) {
          throw new ShortlistBindingError('not-found');
        }

        if (
          shortlist.status !== 'CONFIRMED' ||
          shortlist.confirmedBy !== plan.ownerId ||
          shortlist.confirmedAt === null
        ) {
          throw new ShortlistBindingError('not-confirmed');
        }
      }

      await tx.plan.create({
        data: {
          id: plan.id,
          ownerId: plan.ownerId,
          groupId: plan.groupId,
          currentRevisionId: undefined,
          currentRevisionNumber: plan.currentRevisionNumber,
          status: plan.status,
          tripDate: plan.trip?.date ?? null,
          hoursFrom: plan.trip?.hoursFrom ?? null,
          hoursTo: plan.trip?.hoursTo ?? null,
          startingPoint: plan.trip?.startingPoint ?? null,
          requestId: plan.requestId ?? null,
          mode: plan.mode ?? null,
          shortlistRunId: plan.shortlistRunId ?? null,
        },
      });

      await tx.planRevision.create({
        data: {
          id: revision.id,
          planId: plan.id,
          revisionNumber: revision.revisionNumber,
          content: revision.content as never,
          etag: revision.etag,
          createdAt: revision.createdAt,
        },
      });

      await tx.plan.update({
        where: { id: plan.id },
        data: { currentRevisionId: revision.id },
      });
    });
  }

  async update(plan: Plan): Promise<Plan> {
    // `update` throws P2025 when the row is gone: the same "must exist"
    // contract as the in-memory repository.
    //
    // `requestId` and `mode` are deliberately not written here: an edit
    // belongs to the request that opened it, so the lifecycle identity set at
    // creation is immutable. Writing it back from the caller's copy would let
    // an edit re-attribute a request.
    const row = await this.clientSource().plan.update({
      where: { id: plan.id },
      data: {
        ownerId: plan.ownerId,
        groupId: plan.groupId,
        currentRevisionId: plan.currentRevisionId,
        currentRevisionNumber: plan.currentRevisionNumber,
        status: plan.status,
        tripDate: plan.trip?.date ?? null,
        hoursFrom: plan.trip?.hoursFrom ?? null,
        hoursTo: plan.trip?.hoursTo ?? null,
        startingPoint: plan.trip?.startingPoint ?? null,
      },
    });

    const updated = toPlan(row);

    if (updated === null) {
      throw new Error(`Plan does not exist: ${plan.id}`);
    }

    return updated;
  }

  /**
   * Appends a revision only if the plan still points at the expected one.
   *
   * The transaction locks the plan row, re-checks the pointer, inserts the
   * revision and moves the pointer with a conditional update. A concurrent
   * edit either waits for the lock and then sees the moved pointer, or fails
   * the conditional update and rolls back: no orphan revision is left behind,
   * and the loser learns it lost instead of overwriting the winner.
   */
  async appendRevisionIfCurrent(
    planId: string,
    expectedRevisionId: string,
    revision: PlanRevision,
  ): Promise<Plan | null> {
    try {
      return await this.clientSource().$transaction(async (tx) => {
        // Serialise the two editors on the plan row before deciding anything.
        // Without this lock both transactions insert revision 2 and the loser
        // dies on the (planId, revisionNumber) unique constraint instead of
        // learning cleanly that it lost. The lock is held to commit, so the
        // second caller re-reads the *moved* pointer and returns null.
        const locked = await tx.$queryRaw<
          { currentRevisionId: string | null }[]
        >`SELECT "currentRevisionId" FROM "Plan" WHERE id = ${planId} FOR UPDATE`;

        if (locked[0]?.currentRevisionId !== expectedRevisionId) {
          return null;
        }

        // The revision goes in first: `currentRevisionId` is a foreign key, so
        // the row the plan will point at must exist.
        await tx.planRevision.create({
          data: {
            id: revision.id,
            planId: revision.planId,
            revisionNumber: revision.revisionNumber,
            content: revision.content as never,
            etag: revision.etag,
            createdAt: revision.createdAt,
          },
        });

        const moved = await tx.plan.updateMany({
          where: { id: planId, currentRevisionId: expectedRevisionId },
          data: {
            currentRevisionId: revision.id,
            currentRevisionNumber: revision.revisionNumber,
          },
        });

        if (moved.count !== 1) {
          // The lock makes this unreachable in practice, but the conditional
          // update stays the authority: if it matches nothing, the insert must
          // not be committed. Throwing rolls it back.
          throw new StaleRevisionError();
        }

        const row = await tx.plan.findUnique({ where: { id: planId } });

        return row ? toPlan(row) : null;
      });
    } catch (error) {
      // The only expected failure: this caller lost to a concurrent edit.
      if (error instanceof StaleRevisionError) {
        return null;
      }

      throw error;
    }
  }
}
