import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import {
  IdempotencyFingerprintConflictError,
  type IdempotencyCompletion,
  type IdempotencyRecord,
  type NewIdempotencyRecord,
} from '../../persistence.types.js';
import type { IdempotencyRepository } from '../repository.interfaces.js';
import {
  asDbClient,
  asJson,
  idempotencyScope,
  isUniqueViolation,
  sameJson,
  toIdempotency,
  type DbClient,
} from './prisma-mappers.js';

/// Durable idempotency persistence primitive.
///
/// The database primary key over JSON.stringify([ownerId, endpoint, key])
/// enforces one record per intended scope. Does not implement HTTP middleware
/// or response replay behavior.
export class PrismaIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async claim(input: NewIdempotencyRecord): Promise<IdempotencyRecord | null> {
    const client = this.clientSource();
    try {
      const row = await client.idempotencyRecord.create({
        data: {
          scope: idempotencyScope(
            input.ownerId,
            input.endpoint,
            input.idempotencyKey,
          ),
          ownerId: input.ownerId,
          endpoint: input.endpoint,
          idempotencyKey: input.idempotencyKey,
          runId: input.runId ?? null,
          fingerprint: asJson(input.fingerprint),
          leaseExpiresAt: input.leaseExpiresAt,
          expiresAt: input.expiresAt,
        },
      });
      return toIdempotency(row);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async findByScope(scope: string): Promise<IdempotencyRecord | null> {
    const row = await this.clientSource().idempotencyRecord.findUnique({
      where: { scope },
    });
    return row === null ? null : toIdempotency(row);
  }

  async lockByScope(
    client: unknown,
    scope: string,
  ): Promise<IdempotencyRecord | null> {
    const tx = asDbClient(client);
    const rows = await tx.$queryRaw<
      Array<{
        scope: string;
        ownerId: string;
        endpoint: string;
        idempotencyKey: string;
        runId: string | null;
        fingerprint: import('../../../generated/prisma/client.js').Prisma.JsonValue;
        status: string;
        responseStatus: number | null;
        responseBody:
          import('../../../generated/prisma/client.js').Prisma.JsonValue | null;
        resultRef: string | null;
        leaseExpiresAt: Date;
        expiresAt: Date;
        createdAt: Date;
        updatedAt: Date;
      }>
    >`SELECT * FROM "IdempotencyRecord" WHERE "scope" = ${scope} FOR UPDATE`;
    return rows.length === 0 ? null : toIdempotency(rows[0]!);
  }

  async complete(
    input: IdempotencyCompletion,
    client?: unknown,
  ): Promise<IdempotencyRecord> {
    const run = async (tx: DbClient): Promise<IdempotencyRecord> => {
      const locked = await this.lockByScope(tx, input.scope);
      if (locked === null) {
        throw new Error(`Idempotency record does not exist: ${input.scope}`);
      }
      const row = await tx.idempotencyRecord.update({
        where: { scope: input.scope },
        data: {
          status: 'completed',
          responseStatus: input.responseStatus,
          responseBody: asJson(input.responseBody),
          resultRef: input.resultRef ?? null,
          ...(input.leaseExpiresAt !== undefined
            ? { leaseExpiresAt: input.leaseExpiresAt }
            : {}),
        },
      });
      return toIdempotency(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  async reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    client?: unknown,
  ): Promise<IdempotencyRecord | null> {
    const run = async (tx: DbClient): Promise<IdempotencyRecord | null> => {
      const locked = await this.lockByScope(tx, scope);
      if (
        locked === null ||
        locked.status === 'completed' ||
        locked.leaseExpiresAt > new Date()
      ) {
        return null;
      }
      const row = await tx.idempotencyRecord.update({
        where: { scope },
        data: { status: 'in-progress', leaseExpiresAt: newLeaseExpiresAt },
      });
      return toIdempotency(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }

  /// Rejects reuse of an existing scope with a different request fingerprint.
  async assertFingerprint(
    scope: string,
    fingerprint: unknown,
    client?: unknown,
  ): Promise<IdempotencyRecord> {
    const run = async (tx: DbClient): Promise<IdempotencyRecord> => {
      const locked = await this.lockByScope(tx, scope);
      if (locked === null) {
        throw new Error(`Idempotency record does not exist: ${scope}`);
      }
      if (!sameJson(locked.fingerprint as never, fingerprint)) {
        throw new IdempotencyFingerprintConflictError(scope);
      }
      return locked;
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }
}
