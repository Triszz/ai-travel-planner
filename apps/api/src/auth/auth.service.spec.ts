import { describe, expect, it, vi } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { AccessTokenIssuer } from './access-token-issuer.js';
import { AuthService } from './auth.service.js';
import type { PasswordHasher } from './password-hasher.js';
import { InMemoryUserRepository } from './users/in-memory-user.repository.js';
import {
  EmailAlreadyExistsError,
  type UserRepository,
} from './users/user.repository.js';

function createService(overrides: { users?: UserRepository } = {}) {
  const users = overrides.users ?? new InMemoryUserRepository();

  const hasher = {
    hash: vi.fn(async (password: string) => `hashed(${password})`),
    verify: vi.fn(
      async (password: string, stored: string) =>
        stored === `hashed(${password})`,
    ),
  } satisfies PasswordHasher;

  const issuer = {
    issue: vi.fn(async (userId: string) => ({
      accessToken: `token-for-${userId}`,
      expiresIn: 43_200,
    })),
  } satisfies AccessTokenIssuer;

  return {
    service: new AuthService({ users, hasher, issuer }),
    users,
    hasher,
    issuer,
  };
}

const registerInput = {
  email: 'linh@example.com',
  password: 'correct-horse',
  displayName: 'Linh',
};

async function expectProblem(promise: Promise<unknown>, expected: object) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(ProblemDetailsException);
  expect(error).toMatchObject(expected);
}

describe('AuthService.register', () => {
  it('SVC-01: creates the user and returns id, display name and a token', async () => {
    const { service } = createService();

    const result = await service.register(registerInput);

    expect(result.user.displayName).toBe('Linh');
    expect(result.user.id).toBeTruthy();
    expect(result.accessToken).toBe(`token-for-${result.user.id}`);
    expect(result.expiresIn).toBe(43_200);
  });

  it('SVC-02: stores a hash, never the plain password', async () => {
    const { service, users } = createService();

    await service.register(registerInput);

    const stored = await users.findByEmail('linh@example.com');

    expect(stored?.passwordHash).toBe('hashed(correct-horse)');
    expect(JSON.stringify(stored)).not.toContain('"correct-horse"');
  });

  it('SVC-03: the result carries no password, hash or email', async () => {
    const { service } = createService();

    const result = await service.register(registerInput);

    expect(Object.keys(result).sort()).toEqual([
      'accessToken',
      'expiresIn',
      'user',
    ]);
    expect(Object.keys(result.user).sort()).toEqual(['displayName', 'id']);
  });

  it('SVC-04: a second registration with the same email is 409 email-taken', async () => {
    const { service } = createService();
    await service.register(registerInput);

    await expectProblem(service.register(registerInput), {
      status: 409,
      type: 'email-taken',
      code: 'EMAIL_TAKEN',
    });
  });

  it('SVC-05: a lost race (the repository reports a duplicate) is also 409 email-taken', async () => {
    const racing: UserRepository = {
      findByEmail: async () => null,
      create: async () => {
        throw new EmailAlreadyExistsError();
      },
    };
    const { service } = createService({ users: racing });

    await expectProblem(service.register(registerInput), {
      status: 409,
      type: 'email-taken',
    });
  });

  it('SVC-06: an unexpected repository error is not turned into a 409', async () => {
    const broken: UserRepository = {
      findByEmail: async () => null,
      create: async () => {
        throw new Error('database down');
      },
    };
    const { service } = createService({ users: broken });

    await expect(service.register(registerInput)).rejects.toThrow(
      'database down',
    );
  });

  it('SVC-07: no token is issued when registration fails', async () => {
    const { service, issuer } = createService();
    await service.register(registerInput);
    issuer.issue.mockClear();

    await service.register(registerInput).catch(() => undefined);

    expect(issuer.issue).not.toHaveBeenCalled();
  });
});

describe('AuthService.login', () => {
  it('SVC-10: returns a token for the right email and password', async () => {
    const { service } = createService();
    const { user } = await service.register(registerInput);

    await expect(
      service.login({ email: 'linh@example.com', password: 'correct-horse' }),
    ).resolves.toEqual({
      accessToken: `token-for-${user.id}`,
      expiresIn: 43_200,
    });
  });

  it('SVC-11: a wrong password is 401 invalid-credentials', async () => {
    const { service } = createService();
    await service.register(registerInput);

    await expectProblem(
      service.login({ email: 'linh@example.com', password: 'wrong-password' }),
      { status: 401, type: 'invalid-credentials', code: 'INVALID_CREDENTIALS' },
    );
  });

  it('SVC-12: an unknown email gives the same problem as a wrong password', async () => {
    const { service } = createService();
    await service.register(registerInput);

    const wrongPassword = await service
      .login({ email: 'linh@example.com', password: 'wrong-password' })
      .catch((caught: unknown) => caught);
    const unknownEmail = await service
      .login({ email: 'nobody@example.com', password: 'wrong-password' })
      .catch((caught: unknown) => caught);

    expect(unknownEmail).toBeInstanceOf(ProblemDetailsException);
    expect(unknownEmail).toMatchObject({
      status: (wrongPassword as ProblemDetailsException).status,
      type: (wrongPassword as ProblemDetailsException).type,
      code: (wrongPassword as ProblemDetailsException).code,
      title: (wrongPassword as ProblemDetailsException).title,
      detail: (wrongPassword as ProblemDetailsException).detail,
    });
  });

  it('SVC-13: an unknown email still runs one password comparison (no timing hint)', async () => {
    const { service, hasher } = createService();
    hasher.verify.mockClear();

    await service
      .login({ email: 'nobody@example.com', password: 'whatever-pw' })
      .catch(() => undefined);

    expect(hasher.verify).toHaveBeenCalledTimes(1);
  });

  it('SVC-14: no token is issued for a failed login', async () => {
    const { service, issuer } = createService();
    await service.register(registerInput);
    issuer.issue.mockClear();

    await service
      .login({ email: 'linh@example.com', password: 'wrong-password' })
      .catch(() => undefined);
    await service
      .login({ email: 'nobody@example.com', password: 'wrong-password' })
      .catch(() => undefined);

    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('SVC-15: the email is already normalised by the caller; login finds the stored lower-case address', async () => {
    const { service } = createService();
    await service.register(registerInput);

    await expect(
      service.login({ email: 'linh@example.com', password: 'correct-horse' }),
    ).resolves.toHaveProperty('accessToken');
  });
});
