import type { PrismaClientSource } from '../../places/repositories/prisma-client.js';
import type { NewUser, User } from './user.js';
import type { UserRepository } from './user.repository.js';

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(_user: NewUser): Promise<User> {
    void this.clientSource;
    throw new Error('not implemented');
  }

  async findByEmail(_email: string): Promise<User | null> {
    void this.clientSource;
    throw new Error('not implemented');
  }
}
