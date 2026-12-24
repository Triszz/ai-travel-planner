import { describe, expect, it, vi } from 'vitest';

import { AccountService } from './account.service.js';
import { createAccountSecretVerifier } from './account-secret.js';
import { parseProvisioningBody } from './account.request.js';

const email = 'business@example.com';
const password = 'correct-horse';

describe('account provisioning', () => {
  it('AP-01: parses each account kind and role without trusting a client id', () => {
    const input = parseProvisioningBody({
      email: ' Business@Example.com ',
      password,
      displayName: ' Business ',
      accountType: 'BUSINESS',
      adminRole: 'ADMIN',
      secret: 'server-secret',
    });

    expect(input).toEqual({
      email,
      password,
      displayName: 'Business',
      accountType: 'BUSINESS',
      adminRole: 'ADMIN',
      secret: 'server-secret',
    });
  });

  it.each([
    ['unknown account type', { accountType: 'ADMIN' }],
    ['unknown admin role', { adminRole: 'BUSINESS' }],
    ['oversized display name', { displayName: 'a'.repeat(51) }],
    ['unknown field', { id: 'chosen-by-client' }],
  ])('AP-02: rejects %s', (_name, override) => {
    expect(() =>
      parseProvisioningBody({
        email,
        password,
        displayName: 'Business',
        accountType: 'BUSINESS',
        adminRole: 'NONE',
        ...override,
      }),
    ).toThrow();
  });

  it('AP-03: the wrong secret never reaches the user repository', async () => {
    const create = vi.fn();
    const service = new AccountService(
      { create, findByEmail: async () => null, findByIds: async () => [] },
      { hash: async () => 'hash', verify: async () => true },
      createAccountSecretVerifier('server-secret'),
    );

    await expect(
      service.create({
        email,
        password,
        displayName: 'Business',
        accountType: 'BUSINESS',
        adminRole: 'NONE',
        secret: 'wrong',
      }),
    ).rejects.toMatchObject({ problem: { status: 403, code: 'FORBIDDEN' } });
    expect(create).not.toHaveBeenCalled();
  });

  it('AP-04: a missing server secret refuses every provisioning request', async () => {
    const create = vi.fn();
    const service = new AccountService(
      { create, findByEmail: async () => null, findByIds: async () => [] },
      { hash: async () => 'hash', verify: async () => true },
      createAccountSecretVerifier(undefined),
    );

    await expect(
      service.create({
        email,
        password,
        displayName: 'Business',
        accountType: 'BUSINESS',
        adminRole: 'NONE',
        secret: undefined,
      }),
    ).rejects.toMatchObject({ problem: { status: 403 } });
    expect(create).not.toHaveBeenCalled();
  });

  it('AP-05: the verified secret creates the requested role with a hashed password', async () => {
    const create = vi.fn(async (input: Record<string, unknown>) => ({
      id: 'u1',
      email: input.email as string,
      displayName: input.displayName as string,
      passwordHash: input.passwordHash as string,
      accountType: input.accountType as 'BUSINESS',
      adminRole: input.adminRole as 'NONE',
      createdAt: new Date(),
    }));
    const service = new AccountService(
      { create, findByEmail: async () => null, findByIds: async () => [] },
      { hash: async () => 'hashed', verify: async () => true },
      createAccountSecretVerifier('server-secret'),
    );

    const result = await service.create({
      email,
      password,
      displayName: 'Business',
      accountType: 'BUSINESS',
      adminRole: 'NONE',
      secret: 'server-secret',
    });

    expect(result).toEqual({ userId: 'u1', displayName: 'Business' });
    expect(create.mock.calls[0][0]).toMatchObject({
      accountType: 'BUSINESS',
      adminRole: 'NONE',
      passwordHash: 'hashed',
    });
    expect(create.mock.calls[0][0]).not.toHaveProperty('secret');
  });

  it('AP-06: capabilities are read from stored roles, not from a request body', async () => {
    const service = new AccountService(
      {
        create: vi.fn(),
        findByEmail: async () => null,
        findByIds: async () => [
          {
            id: 'u1',
            email,
            displayName: 'Business admin',
            passwordHash: 'hash',
            accountType: 'BUSINESS',
            adminRole: 'ADMIN',
            createdAt: new Date(),
          },
        ],
      },
      { hash: async () => 'hash', verify: async () => true },
      createAccountSecretVerifier(undefined),
    );

    await expect(service.findAccount('u1')).resolves.toEqual({
      id: 'u1',
      accountType: 'BUSINESS',
      adminRole: 'ADMIN',
    });
  });
});
