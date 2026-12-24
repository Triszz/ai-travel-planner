import type { PlanningRequest } from '../../domain/planning-request.js';
import type {
  MintedPlanningRequest,
  PlanningRequestRepository,
} from '../planning-request.repository.js';
import { InMemoryStore } from './in-memory.store.js';

export class InMemoryPlanningRequestRepository implements PlanningRequestRepository {
  constructor(private readonly store: InMemoryStore) {}

  async create(request: MintedPlanningRequest): Promise<void> {
    if (this.store.planningRequests.has(request.requestId)) {
      throw new Error(`Request ID already exists: ${request.requestId}`);
    }

    this.store.planningRequests.set(
      request.requestId,
      structuredClone(request),
    );
  }

  async findById(requestId: string): Promise<PlanningRequest | null> {
    const stored = this.store.planningRequests.get(requestId);

    return stored ? structuredClone(stored) : null;
  }
}
