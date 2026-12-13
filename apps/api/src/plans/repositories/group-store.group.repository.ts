import type { GroupStore } from '../../groups/group.store.js';
import type { Group } from '../domain/group.js';
import type { GroupRepository } from './group.repository.js';

/**
 * The plans-side view of a group, read from the one group store the
 * application uses.
 *
 * `GroupStore` is the authoritative storage of groups (PostgreSQL in
 * production, an in-memory store in the HTTP tests). Reading it through this
 * adapter means a group created through `/api/v1/groups` is the same group that
 * a draft or a Save is checked against; a separate store would answer `404` for
 * every real group.
 */
export class GroupStoreGroupRepository implements GroupRepository {
  constructor(private readonly groups: GroupStore) {}

  async findById(groupId: string): Promise<Group | null> {
    const group = await this.groups.findById(groupId);

    if (group === null) {
      return null;
    }

    return { id: group.id, budgetVnd: group.totalBudgetVnd };
  }
}
