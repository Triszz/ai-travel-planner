import type { User } from './user.js';

/** Looking users up by id, for modules that only need to show who someone is. */
export interface UserDirectory {
  /** The users with these ids. Unknown ids are skipped; the order is not defined. */
  findByIds(ids: string[]): Promise<User[]>;
}
