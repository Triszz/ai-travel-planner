import type { PlanMode } from '../domain/plan.js';
import type { PlanningRequest } from '../domain/planning-request.js';

/**
 * A request the server has just minted, so its mode is known to be valid.
 *
 * The read side of the registry can report `null` (a corrupted row), but a
 * write always has a real mode.
 */
export type MintedPlanningRequest = Omit<PlanningRequest, 'mode'> & {
  readonly mode: PlanMode;
};

/**
 * The server's record of the planning requests it minted.
 *
 * Persistence sits behind this interface like every other repository, so the
 * HTTP tests use an in-memory implementation and the application uses
 * PostgreSQL. No in-process-only registry is used in production: a map would
 * forget every request on restart and could not be checked by another process.
 */
export interface PlanningRequestRepository {
  /** Records a request the server just minted. */
  create(request: MintedPlanningRequest): Promise<void>;

  /** The request with this id, or null when the server never minted it. */
  findById(requestId: string): Promise<PlanningRequest | null>;
}
