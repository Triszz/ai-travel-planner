import type { NewUser, User } from './user.js';

export const USER_REPOSITORY = Symbol('USER_REPOSITORY');

/** Thrown by `UserRepository.create` when the email is already registered. */
export class EmailAlreadyExistsError extends Error {
  constructor(message = 'Email already exists') {
    super(message);
    this.name = 'EmailAlreadyExistsError';
  }
}

export interface UserRepository {
  /** Creates a user and assigns its id. Rejects with `EmailAlreadyExistsError`. */
  create(user: NewUser): Promise<User>;

  /** Exact match on the stored (already normalised) email. */
  findByEmail(email: string): Promise<User | null>;
}
