import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import {
  IdempotencyFingerprintConflictError,
  WorkerFenceError,
  type IdempotencyCompletion,
  type IdempotencyRecord,
  type NewIdempotencyRecord,
} from '../../persistence.types.js';
import type { IdempotencyRepository } from '../idempotency.port.js';
import {
  asDbClient,
  asJson,
  idempotencyScope,
  sameJson,
  toIdempotency,
  type DbClient,
} from './prisma-mappers.js';

/// Durable idempotency persistence primitive.
///
/// `scope = JSON.stringify([ownerId, endpoint, idempotencyKey])` is the table
/// primary key. Claim uses `INSERT ... ON CONFLICT DO NOTHING` so PostgreSQL
/// never aborts the surrounding transaction on a duplicate key; the winner is
/// then locked and fingerprint-checked. `workerId` fences completion and lease
/// reclamation. Does not implement HTTP middleware or endpoint behavior.
export class PrismaIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  /// Atomic claim-or-return-existing. Returns the durable record for the same
  /// scope and fingerprint (whether newly claimed or previously created), and
  /// throws IdempotencyFingerprintConflictError when the same scope is reused
  /// with a different fingerprint.
  async claim(
    input: NewIdempotencyRecord,
    client?: unknown,
  ): Promise<IdempotencyRecord> {
    const scope = idempotencyScope(
      input.ownerId,
      input.endpoint,
      input.idempotencyKey,
    );
    const run = async (tx: DbClient): Promise<IdempotencyRecord> => {
      // Serialized here: a raw query sends a bare string as text, which is not
      // valid JSON, and every endpoint uses a hex digest as its fingerprint.
      const inserted = await tx.$queryRaw<
        Array<{ scope: string }>
      >`INSERT INTO "IdempotencyRecord"
          ("scope", "ownerId", "endpoint", "idempotencyKey", "runId",
           "fingerprint", "status", "workerId", "leaseExpiresAt", "expiresAt", "createdAt", "updatedAt")
        VALUES (${scope}, ${input.ownerId}, ${input.endpoint}, ${input.idempotencyKey},
          ${input.runId ?? null}, ${JSON.stringify(input.fingerprint)}::jsonb, 'in-progress',
          ${input.workerId}, ${input.leaseExpiresAt}, ${input.expiresAt}, NOW(), NOW())
        ON CONFLICT ("scope") DO NOTHING
        RETURNING "scope"`;
      if (inserted.length === 1) {
        const row = await tx.idempotencyRecord.findUniqueOrThrow({
          where: { scope },
        });
        return toIdempotency(row);
      }
      // Lost the insert race: lock the winner row and assert its fingerprint.
      const existing = await this.lockByScope(tx, scope);
      if (existing === null) {
        throw new Error(`Idempotency record disappeared: ${scope}`);
      }
      if (!sameJson(existing.fingerprint as never, input.fingerprint)) {
        throw new IdempotencyFingerprintConflictError(scope);
      }
      return existing;
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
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
        workerId: string | null;
        expiresAt: Date;
        createdAt: Date;
        updatedAt: Date;
      }>
    >`SELECT * FROM "IdempotencyRecord" WHERE "scope" = ${scope} FOR UPDATE`;
    return rows.length === 0 ? null : toIdempotency(rows[0]!);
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

  /// Exactly-once completion for a fenced worker. A valid owner may replay
  /// the identical completed result; any other worker or changed result fails
  /// with WorkerFenceError.
  async complete(
    input: IdempotencyCompletion,
    client?: unknown,
  ): Promise<IdempotencyRecord> {
    const run = async (tx: DbClient): Promise<IdempotencyRecord> => {
      const locked = await this.lockByScope(tx, input.scope);
      if (locked === null) {
        throw new Error(`Idempotency record does not exist: ${input.scope}`);
      }
      if (locked.workerId !== input.workerId) {
        throw new WorkerFenceError('Idempotency worker token does not match');
      }
      if (locked.status === 'completed') {
        if (
          locked.responseStatus === input.responseStatus &&
          sameJson(locked.responseBody as never, input.responseBody) &&
          locked.resultRef === (input.resultRef ?? null)
        ) {
          return locked;
        }
        throw new WorkerFenceError(
          'Conflicting completion of a settled record',
        );
      }
      if (
        locked.status !== 'in-progress' ||
        locked.leaseExpiresAt <= new Date()
      ) {
        throw new WorkerFenceError(
          'Idempotency lease expired before completion',
        );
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

  async markRetryable(
    scope: string,
    workerId: string,
    client?: unknown,
  ): Promise<boolean> {
    const db = client === undefined ? this.clientSource() : asDbClient(client);
    const { count } = await db.idempotencyRecord.updateMany({
      where: { scope, workerId, status: 'in-progress' },
      data: { status: 'failed-retryable', leaseExpiresAt: new Date() },
    });
    return count === 1;
  }

  /// Atomically transfers an expired in-progress scope to `workerId`.
  /// Completed records and live leases are never reclaimed.
  async reclaimExpiredLease(
    scope: string,
    newLeaseExpiresAt: Date,
    workerId: string,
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
        data: {
          status: 'in-progress',
          workerId,
          leaseExpiresAt: newLeaseExpiresAt,
        },
      });
      return toIdempotency(row);
    };
    return client === undefined
      ? this.clientSource().$transaction(run)
      : run(asDbClient(client));
  }
}
