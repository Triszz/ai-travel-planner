import { randomUUID } from 'node:crypto';

import type { NewUser, User } from './user.js';
import type { UserDirectory } from './user-directory.js';
import {
  EmailAlreadyExistsError,
  type UserRepository,
} from './user.repository.js';

export class InMemoryUserRepository implements UserRepository, UserDirectory {
  private readonly usersByEmail = new Map<string, User>();

  async create(input: NewUser): Promise<User> {
    if (this.usersByEmail.has(input.email)) {
      throw new EmailAlreadyExistsError();
    }

    const user: User = {
      id: randomUUID(),
      email: input.email,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      accountType: input.accountType ?? 'MEMBER',
      adminRole: input.adminRole ?? 'NONE',
      createdAt: new Date(),
    };

    this.usersByEmail.set(user.email, user);

    return { ...user };
  }

  async findByEmail(email: string): Promise<User | null> {
    const user = this.usersByEmail.get(email);

    return user ? { ...user } : null;
  }

  async findByIds(ids: string[]): Promise<User[]> {
    const wanted = new Set(ids);

    return [...this.usersByEmail.values()]
      .filter((user) => wanted.has(user.id))
      .map((user) => ({ ...user }));
  }
}
