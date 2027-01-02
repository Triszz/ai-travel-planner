import type { CandidateShortlistRecord } from '../../../candidate-workflow/persistence.types.js';
import type { Plan } from '../../domain/plan.js';
import type { PlanRevision } from '../../domain/plan-revision.js';
import type { Publication } from '../../domain/publication.js';
import type { Group } from '../../domain/group.js';
import type { GroupMember } from '../../domain/group-member.js';
import type { PlanEditor } from '../../domain/plan-editor.js';
import type { PricedScheduleItem } from '../../domain/budget-calculator.js';
import type { PlanningRequest } from '../../domain/planning-request.js';

export interface StoredHttpResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
}

export type IdempotencyRecord =
  | {
      state: 'in-progress';
      fingerprint: string;
      expiresAt: number;
    }
  | {
      state: 'completed';
      fingerprint: string;
      expiresAt: number;
      response: StoredHttpResponse;
    };

export class InMemoryStore {
  readonly plans = new Map<string, Plan>();

  readonly revisions = new Map<string, PlanRevision>();

  readonly publications = new Map<string, Publication>();

  readonly groups = new Map<string, Group>();
  readonly groupMembers = new Map<string, GroupMember>();

  /** Explicit editor grants, keyed by JSON.stringify([planId, userId]). */
  readonly planEditors = new Map<string, PlanEditor>();

  readonly itemPrices = new Map<string, PricedScheduleItem>();

  readonly idempotencyRecords = new Map<string, IdempotencyRecord>();

  /** The candidate shortlists used by the in-memory test harness. */
  readonly candidateShortlists = new Map<string, CandidateShortlistRecord>();

  /** The planning requests the server minted, by request id. */
  readonly planningRequests = new Map<string, PlanningRequest>();
}
