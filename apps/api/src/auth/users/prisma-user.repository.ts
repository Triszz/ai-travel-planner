import type { PrismaClientSource } from '../../places/repositories/prisma-client.js';
import type { NewUser, User } from './user.js';
import type { UserDirectory } from './user-directory.js';
import {
  EmailAlreadyExistsError,
  type UserRepository,
} from './user.repository.js';

/** Prisma's error code for a violated unique constraint. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION
  );
}

/** Copies the known columns only, so nothing extra can leak out of a row. */
function toUser(row: User): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    accountType: row.accountType,
    adminRole: row.adminRole,
    createdAt: row.createdAt,
  };
}

export class PrismaUserRepository implements UserRepository, UserDirectory {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(user: NewUser): Promise<User> {
    try {
      // The id and the date are chosen by Prisma and the database, never by
      // the caller. The unique index on `email` is the final guard against two
      // registrations of the same address at the same time.
      const data: {
        email: NewUser['email'];
        displayName: NewUser['displayName'];
        passwordHash: NewUser['passwordHash'];
        accountType?: NewUser['accountType'];
        adminRole?: NewUser['adminRole'];
      } = {
        email: user.email,
        displayName: user.displayName,
        passwordHash: user.passwordHash,
      };

      if (user.accountType !== undefined) {
        data.accountType = user.accountType;
      }
      if (user.adminRole !== undefined) {
        data.adminRole = user.adminRole;
      }

      const row = await this.clientSource().user.create({ data });

      return toUser(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new EmailAlreadyExistsError();
      }

      throw error;
    }
  }

  async findByEmail(email: string): Promise<User | null> {
    const row = await this.clientSource().user.findUnique({ where: { email } });

    return row ? toUser(row) : null;
  }

  async findByIds(ids: string[]): Promise<User[]> {
    const unique = [...new Set(ids)];

    if (unique.length === 0) {
      return [];
    }

    const rows = await this.clientSource().user.findMany({
      where: { id: { in: unique } },
    });

    return rows.map(toUser);
  }
}
