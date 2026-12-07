import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { StoredGroup, StoredMember } from './group.js';
import type { GroupStore } from './group.store.js';
import { isGroupId } from './groups.validation.js';

export function groupNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'group-not-found',
    code: 'GROUP_NOT_FOUND',
    title: 'Not Found',
    detail: 'The group does not exist or you are not an active member of it.',
  });
}

/**
 * The one rule for "is this person in this group": anyone who is not an
 * ACTIVE member (a stranger, someone who left, an inactive owner, a malformed
 * id) gets the same `404 group-not-found`, so nothing about a group leaks.
 */
export async function requireActiveMember(
  groups: GroupStore,
  userId: string,
  groupId: string,
): Promise<{ group: StoredGroup; member: StoredMember }> {
  if (!isGroupId(groupId)) {
    throw groupNotFound();
  }

  const group = await groups.findById(groupId);
  const member = group?.members.find(
    (candidate) => candidate.userId === userId && candidate.status === 'active',
  );

  if (!group || !member) {
    throw groupNotFound();
  }

  return { group, member };
}
