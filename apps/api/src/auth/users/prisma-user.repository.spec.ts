import { describe, expect, it, vi } from 'vitest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { PrismaUserRepository } from './prisma-user.repository.js';
import { EmailAlreadyExistsError } from './user.repository.js';

const row = {
  id: '5e885c49-6306-4422-a584-a59a15a7223b',
  email: 'linh@example.com',
  displayName: 'Linh',
  passwordHash: 'salt:hash',
  createdAt: new Date('2026-12-06T10:00:00.000Z'),
};

const newUser = {
  email: 'linh@example.com',
  displayName: 'Linh',
  passwordHash: 'salt:hash',
};

function createRepository(user: {
  create?: ReturnType<typeof vi.fn>;
  findUnique?: ReturnType<typeof vi.fn>;
  findMany?: ReturnType<typeof vi.fn>;
}) {
  const clientSource = vi.fn(() => ({ user }) as unknown as PrismaClient);

  return { repository: new PrismaUserRepository(clientSource), clientSource };
}

describe('PrismaUserRepository (without a database)', () => {
  it('PRU-01: create saves the three fields and returns the stored user', async () => {
    const create = vi.fn().mockResolvedValue(row);
    const { repository } = createRepository({ create });

    await expect(repository.create(newUser)).resolves.toEqual(row);
    expect(create).toHaveBeenCalledWith({ data: newUser });
  });

  it('PRU-02: create never sends an id or a date, the database side chooses them', async () => {
    const create = vi.fn().mockResolvedValue(row);
    const { repository } = createRepository({ create });

    await repository.create({
      ...newUser,
      id: 'attacker-chosen',
      createdAt: new Date(0),
    } as typeof newUser);

    expect(Object.keys(create.mock.calls[0][0].data).sort()).toEqual([
      'displayName',
      'email',
      'passwordHash',
    ]);
  });

  it('PRU-03: a unique-constraint violation (Prisma P2002) is an EmailAlreadyExistsError', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('Unique'), { code: 'P2002' }));
    const { repository } = createRepository({ create });

    await expect(repository.create(newUser)).rejects.toBeInstanceOf(
      EmailAlreadyExistsError,
    );
  });

  it('PRU-04: any other database error is passed on unchanged', async () => {
    const failure = Object.assign(new Error('connection lost'), {
      code: 'P1001',
    });
    const { repository } = createRepository({
      create: vi.fn().mockRejectedValue(failure),
    });

    await expect(repository.create(newUser)).rejects.toBe(failure);
  });

  it('PRU-05: an error without a code is passed on unchanged', async () => {
    const failure = new Error('boom');
    const { repository } = createRepository({
      create: vi.fn().mockRejectedValue(failure),
    });

    await expect(repository.create(newUser)).rejects.toBe(failure);
  });

  it('PRU-06: findByEmail looks the user up by exact email and returns it', async () => {
    const findUnique = vi.fn().mockResolvedValue(row);
    const { repository } = createRepository({ findUnique });

    await expect(repository.findByEmail('linh@example.com')).resolves.toEqual(
      row,
    );
    expect(findUnique).toHaveBeenCalledWith({
      where: { email: 'linh@example.com' },
    });
  });

  it('PRU-07: findByEmail returns null when there is no such user', async () => {
    const { repository } = createRepository({
      findUnique: vi.fn().mockResolvedValue(null),
    });

    await expect(repository.findByEmail('nobody@example.com')).resolves.toBe(
      null,
    );
  });

  it('PRU-08: the client is not created until a query runs, and is asked for on every query', async () => {
    const { repository, clientSource } = createRepository({
      create: vi.fn().mockResolvedValue(row),
      findUnique: vi.fn().mockResolvedValue(row),
    });

    expect(clientSource).not.toHaveBeenCalled();

    await repository.create(newUser);
    await repository.findByEmail(row.email);

    expect(clientSource).toHaveBeenCalledTimes(2);
  });

  it('PRU-09: findByIds asks for the distinct ids in one query and returns the users', async () => {
    const findMany = vi.fn().mockResolvedValue([row]);
    const { repository } = createRepository({ findMany });

    await expect(repository.findByIds([row.id, row.id])).resolves.toEqual([
      row,
    ]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({ where: { id: { in: [row.id] } } });
  });

  it('PRU-10: findByIds with no ids does not query the database', async () => {
    const findMany = vi.fn();
    const { repository, clientSource } = createRepository({ findMany });

    await expect(repository.findByIds([])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    expect(clientSource).not.toHaveBeenCalled();
  });
});
