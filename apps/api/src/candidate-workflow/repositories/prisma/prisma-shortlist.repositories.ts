import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type {
  CandidateItemRecord,
  CandidateItemUpdate,
  CandidateShortlistRecord,
  CandidateShortlistWithItems,
  NewCandidateItem,
  NewCandidateShortlist,
  ShortlistConfirmation,
  ShortlistStateUpdate,
} from '../../persistence.types.js';
import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from '../repository.interfaces.js';
import {
  asDbClient,
  isUniqueViolation,
  ShortlistVersionConflictError,
  toItem,
  toShortlist,
  type DbClient,
} from './prisma-mappers.js';

/// Prisma implementation of the shortlist persistence primitive.
///
/// Ownership and group are copied from the server-owned PlanningRun inside the
/// creation transaction: callers cannot supply them. No TTL or state-machine
/// policy lives here.
export class PrismaCandidateShortlistRepository implements CandidateShortlistRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(
    input: NewCandidateShortlist,
    client?: unknown,
  ): Promise<CandidateShortlistRecord> {
    const insert = async (tx: DbClient): Promise<CandidateShortlistRecord> => {
      const run = await tx.planningRun.findUnique({
        where: { id: input.runId },
        select: { id: true, ownerId: true, groupId: true },
      });
      if (run === null) {
        throw new Error(`PlanningRun does not exist: ${input.runId}`);
      }
      const row = await tx.candidateShortlist.create({
        data: {
          runId: input.runId,
          ownerId: run.ownerId,
          groupId: run.groupId,
          status: input.status,
          stage: input.stage ?? null,
          expiresAt: input.expiresAt ?? null,
          ...(input.planningInput !== undefined
            ? { planningInput: input.planningInput as never }
            : {}),
        },
      });
      return toShortlist(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(insert)
      : insert(asDbClient(client));
  }

  async findByRunId(runId: string): Promise<CandidateShortlistRecord | null> {
    const row = await this.clientSource().candidateShortlist.findUnique({
      where: { runId },
    });
    return row === null ? null : toShortlist(row);
  }

  async findById(id: string): Promise<CandidateShortlistRecord | null> {
    const row = await this.clientSource().candidateShortlist.findUnique({
      where: { id },
    });
    return row === null ? null : toShortlist(row);
  }

  async inTransaction<T>(work: (client: unknown) => Promise<T>): Promise<T> {
    return this.clientSource().$transaction((tx) => work(tx));
  }

  async loadWithItems(
    runId: string,
    client?: unknown,
  ): Promise<CandidateShortlistWithItems | null> {
    const db = client === undefined ? this.clientSource() : asDbClient(client);
    const row = await db.candidateShortlist.findUnique({
      where: { runId },
      include: { items: { orderBy: { ordinal: 'asc' } } },
    });
    if (row === null) return null;
    return {
      shortlist: toShortlist(row),
      items: row.items.map(toItem),
    };
  }

  async lockByRunId(
    client: unknown,
    runId: string,
  ): Promise<CandidateShortlistRecord | null> {
    const tx = asDbClient(client);
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        runId: string;
        ownerId: string;
        groupId: string | null;
        status: string;
        stage: string | null;
        attempt: number;
        version: number;
        confirmedAt: Date | null;
        confirmedBy: string | null;
        expiresAt: Date | null;
        planningInput:
          import('../../../generated/prisma/client.js').Prisma.JsonValue | null;
        schedulePlanId: string | null;
        createdAt: Date;
        updatedAt: Date;
      }>
    >`SELECT * FROM "CandidateShortlist" WHERE "runId" = ${runId} FOR UPDATE`;
    return rows.length === 0 ? null : toShortlist(rows[0]!);
  }

  async updateState(
    input: ShortlistStateUpdate & { runId: string },
    client?: unknown,
  ): Promise<CandidateShortlistRecord> {
    const run = async (tx: DbClient): Promise<CandidateShortlistRecord> => {
      const locked = await this.lockByRunId(tx, input.runId);
      if (locked === null) {
        throw new Error(`Shortlist does not exist: ${input.runId}`);
      }
      if (locked.version !== input.expectedVersion) {
        throw new ShortlistVersionConflictError(input.runId);
      }
      const row = await tx.candidateShortlist.update({
        where: { runId: input.runId },
        data: {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.stage !== undefined ? { stage: input.stage } : {}),
          ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
          ...(input.expiresAt !== undefined
            ? { expiresAt: input.expiresAt }
            : {}),
          ...(input.schedulePlanId !== undefined
            ? { schedulePlanId: input.schedulePlanId }
            : {}),
          version: { increment: 1 },
        },
      });
      return toShortlist(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  async recordConfirmation(
    input: ShortlistConfirmation & { runId: string },
    client?: unknown,
  ): Promise<CandidateShortlistRecord> {
    const run = async (tx: DbClient): Promise<CandidateShortlistRecord> => {
      const locked = await this.lockByRunId(tx, input.runId);
      if (locked === null) {
        throw new Error(`Shortlist does not exist: ${input.runId}`);
      }
      if (locked.version !== input.expectedVersion) {
        throw new ShortlistVersionConflictError(input.runId);
      }
      if (locked.ownerId !== input.confirmedBy) {
        throw new Error('Only the shortlist owner may confirm it');
      }
      const row = await tx.candidateShortlist.update({
        where: { runId: input.runId },
        data: {
          status: input.status,
          confirmedAt: input.confirmedAt,
          confirmedBy: input.confirmedBy,
          version: { increment: 1 },
        },
      });
      return toShortlist(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }
}

/// Prisma implementation of stable candidate persistence.
export class PrismaCandidateItemRepository implements CandidateItemRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async createMany(
    items: NewCandidateItem[],
    client?: unknown,
  ): Promise<CandidateItemRecord[]> {
    if (items.length === 0) return [];
    const db = client === undefined ? this.clientSource() : asDbClient(client);
    try {
      const rows = await db.candidateItem.createManyAndReturn({
        data: items.map((item) => ({
          ...(item.candidateId !== undefined
            ? { candidateId: item.candidateId }
            : {}),
          shortlistId: item.shortlistId,
          placeId: item.placeId,
          ordinal: item.ordinal,
          scores: item.scores as never,
          reasoning: item.reasoning as never,
          selection: item.selection ?? true,
          pinned: item.pinned ?? false,
          provenance: item.provenance as never,
        })),
      });
      return rows.map(toItem);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new Error('Duplicate candidate place or ordinal in shortlist');
      }
      throw error;
    }
  }

  async findByCandidateId(
    candidateId: string,
  ): Promise<CandidateItemRecord | null> {
    const row = await this.clientSource().candidateItem.findUnique({
      where: { candidateId },
    });
    return row === null ? null : toItem(row);
  }

  async updateSelectionAndPin(
    input: CandidateItemUpdate,
    client?: unknown,
  ): Promise<CandidateItemRecord> {
    const run = async (tx: DbClient): Promise<CandidateItemRecord> => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; version: number }>
      >`SELECT "id", "version" FROM "CandidateShortlist" WHERE "id" = (SELECT "shortlistId" FROM "CandidateItem" WHERE "candidateId" = ${input.candidateId}) FOR UPDATE`;
      if (locked.length === 0) {
        throw new Error(`Candidate does not exist: ${input.candidateId}`);
      }
      if (locked[0]!.version !== input.expectedVersion) {
        throw new ShortlistVersionConflictError(locked[0]!.id);
      }
      const updated = await tx.candidateItem.updateMany({
        where: { candidateId: input.candidateId },
        data: {
          ...(input.selection !== undefined
            ? { selection: input.selection }
            : {}),
          ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        },
      });
      if (updated.count !== 1) {
        throw new Error(`Candidate does not exist: ${input.candidateId}`);
      }
      await tx.candidateShortlist.update({
        where: { id: locked[0]!.id },
        data: { version: { increment: 1 } },
      });
      const row = await tx.candidateItem.findUnique({
        where: { candidateId: input.candidateId },
      });
      if (row === null) {
        throw new Error(`Candidate does not exist: ${input.candidateId}`);
      }
      return toItem(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }
}
