import type { StoredMember } from '../../groups/group.js';
import type { GroupStore } from '../../groups/group.store.js';
import type { GroupMember } from '../domain/group-member.js';
import type { GroupMemberRepository } from './group-member.repository.js';

function toGroupMember(groupId: string, member: StoredMember): GroupMember {
  return {
    groupId,
    userId: member.userId,
    status: member.status,
    spendingCapVnd: member.spendingCapVnd,
  };
}

/**
 * The plans-side view of group members, read from the one group store the
 * application uses.
 *
 * Like the in-memory twin it returns every member, active or not: the budget
 * rules decide which ones count, not this repository.
 */
export class GroupStoreGroupMemberRepository implements GroupMemberRepository {
  constructor(private readonly groups: GroupStore) {}

  async findByGroupId(groupId: string): Promise<GroupMember[]> {
    const group = await this.groups.findById(groupId);

    if (group === null) {
      return [];
    }

    return group.members.map((member) => toGroupMember(groupId, member));
  }

  async findByGroupAndUser(
    groupId: string,
    userId: string,
  ): Promise<GroupMember | null> {
    const members = await this.findByGroupId(groupId);

    return members.find((member) => member.userId === userId) ?? null;
  }
}
