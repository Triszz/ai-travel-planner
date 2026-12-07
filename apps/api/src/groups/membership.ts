import type { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { StoredGroup, StoredMember } from './group.js';
import type { GroupStore } from './group.store.js';

export function groupNotFound(): ProblemDetailsException {
  throw new Error('not implemented');
}

export async function requireActiveMember(
  _groups: GroupStore,
  _userId: string,
  _groupId: string,
): Promise<{ group: StoredGroup; member: StoredMember }> {
  throw new Error('not implemented');
}
