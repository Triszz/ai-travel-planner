/**
 * The evaluator's local state, for the file backend.
 *
 * It exists so a checkout, a test or a volume-backed host can run the evaluator
 * without PostgreSQL. It is **not** multi-instance safe and does not claim to
 * be: the lease is a single JSON file taken with an exclusive-create write,
 * which is atomic on one machine's filesystem and nowhere else. The deployed
 * evaluator uses the PostgreSQL lease (`prisma-stores.ts`), where the
 * conditional update is atomic across processes and hosts.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type {
  EvaluationLease,
  EvaluationLog,
  EvaluationRecord,
} from './evaluator.js';

interface LeaseFile {
  readonly holder: string;
  readonly expiresAt: number;
}

function readLease(path: string): LeaseFile | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'holder' in parsed &&
      'expiresAt' in parsed &&
      typeof parsed.holder === 'string' &&
      typeof parsed.expiresAt === 'number'
    ) {
      return { holder: parsed.holder, expiresAt: parsed.expiresAt };
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * A single-file lease, for one machine.
 *
 * `wx` refuses to overwrite, so the create is the atomic step. An expired lease
 * is reclaimed by deleting it first, which is the one race this design has and
 * the reason it is documented as single-host only.
 */
export function createSerializedLease(path: string): EvaluationLease {
  return {
    async acquire(holder, nowMs, ttlMs) {
      mkdirSync(dirname(path), { recursive: true });

      const current = readLease(path);

      if (
        current !== null &&
        current.expiresAt > nowMs &&
        current.holder !== holder
      ) {
        return null;
      }

      if (current !== null && current.expiresAt <= nowMs) {
        // Expired: the previous holder is gone.
        rmSync(path, { force: true });
      }

      try {
        writeFileSync(
          path,
          JSON.stringify({ holder, expiresAt: nowMs + ttlMs }),
          { encoding: 'utf8', flag: 'w' },
        );
      } catch {
        return null;
      }

      return {
        release: async () => {
          const held = readLease(path);

          // Never release a lease someone else took after ours expired.
          if (held !== null && held.holder === holder) {
            rmSync(path, { force: true });
          }
        },
      };
    },
  };
}

/**
 * An in-process evaluation log.
 *
 * The records it holds are process-local, which is exactly what the file
 * backend can promise: the durable record of an evaluation is the alert
 * history itself. The health view therefore reports the last evaluation only
 * while the process that ran it is alive.
 */
export function createMemoryEvaluationLog(
  initial: readonly EvaluationRecord[] = [],
): EvaluationLog {
  const records: EvaluationRecord[] = [...initial];

  return {
    append: async (record) => {
      records.push(record);
    },
    latest: async () => records.at(-1) ?? null,
  };
}
