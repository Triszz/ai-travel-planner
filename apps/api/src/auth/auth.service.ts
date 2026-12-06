import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type {
  AccessTokenIssuer,
  IssuedAccessToken,
} from './access-token-issuer.js';
import type { LoginInput, RegisterInput } from './auth.validation.js';
import type { PasswordHasher } from './password-hasher.js';
import {
  EmailAlreadyExistsError,
  type UserRepository,
} from './users/user.repository.js';

export interface AuthServiceDependencies {
  users: UserRepository;
  hasher: PasswordHasher;
  issuer: AccessTokenIssuer;
}

export interface RegisterResult extends IssuedAccessToken {
  user: { id: string; displayName: string };
}

/**
 * A well-formed hash of nothing in particular. For an unknown email we still
 * run one real password comparison against it, so the response time does not
 * reveal whether the email is registered.
 */
const UNKNOWN_USER_HASH = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

function emailTaken(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 409,
    type: 'email-taken',
    code: 'EMAIL_TAKEN',
    title: 'Conflict',
    detail: 'An account with this email already exists.',
  });
}

function invalidCredentials(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 401,
    type: 'invalid-credentials',
    code: 'INVALID_CREDENTIALS',
    title: 'Unauthorized',
    detail: 'The email or password is incorrect.',
  });
}

export class AuthService {
  constructor(private readonly dependencies: AuthServiceDependencies) {}

  async register(input: RegisterInput): Promise<RegisterResult> {
    const { users, hasher, issuer } = this.dependencies;
    const passwordHash = await hasher.hash(input.password);

    let user;

    try {
      user = await users.create({
        email: input.email,
        displayName: input.displayName,
        passwordHash,
      });
    } catch (error) {
      // Also covers two registrations racing: the repository decides.
      if (error instanceof EmailAlreadyExistsError) {
        throw emailTaken();
      }

      throw error;
    }

    return {
      user: { id: user.id, displayName: user.displayName },
      ...(await issuer.issue(user.id)),
    };
  }

  async login(input: LoginInput): Promise<IssuedAccessToken> {
    const { users, hasher, issuer } = this.dependencies;
    const user = await users.findByEmail(input.email);

    const matches = await hasher.verify(
      input.password,
      user?.passwordHash ?? UNKNOWN_USER_HASH,
    );

    if (!user || !matches) {
      throw invalidCredentials();
    }

    return issuer.issue(user.id);
  }
}
