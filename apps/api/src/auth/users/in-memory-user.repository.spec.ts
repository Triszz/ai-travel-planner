import { describe, expect, it } from 'vitest';

import { InMemoryUserRepository } from './in-memory-user.repository.js';
import { EmailAlreadyExistsError } from './user.repository.js';

const newUser = {
  email: 'linh@example.com',
  displayName: 'Linh',
  passwordHash: 'salt:hash',
};

describe('InMemoryUserRepository', () => {
  it('creates a user with a generated id', async () => {
    const repository = new InMemoryUserRepository();

    const user = await repository.create(newUser);

    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(user).toMatchObject(newUser);
  });

  it('finds a user by email', async () => {
    const repository = new InMemoryUserRepository();
    const created = await repository.create(newUser);

    await expect(repository.findByEmail(newUser.email)).resolves.toEqual(
      created,
    );
  });

  it('returns null for an unknown email', async () => {
    const repository = new InMemoryUserRepository();

    await expect(repository.findByEmail('nobody@example.com')).resolves.toBe(
      null,
    );
  });

  it('rejects a second user with the same email', async () => {
    const repository = new InMemoryUserRepository();
    await repository.create(newUser);

    await expect(
      repository.create({ ...newUser, displayName: 'Other' }),
    ).rejects.toBeInstanceOf(EmailAlreadyExistsError);
  });

  it('does not let a caller change stored data through a returned object', async () => {
    const repository = new InMemoryUserRepository();
    const created = await repository.create(newUser);

    created.displayName = 'Changed';

    const stored = await repository.findByEmail(newUser.email);

    expect(stored?.displayName).toBe('Linh');
  });

  it('findByIds returns the users with those ids and skips unknown ids', async () => {
    const repository = new InMemoryUserRepository();
    const first = await repository.create(newUser);
    const second = await repository.create({
      ...newUser,
      email: 'tuan@example.com',
      displayName: 'Tuan',
    });
    await repository.create({ ...newUser, email: 'other@example.com' });

    const found = await repository.findByIds([second.id, first.id, 'unknown']);

    expect(found.map((user) => user.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  it('findByIds with no ids returns nothing', async () => {
    const repository = new InMemoryUserRepository();
    await repository.create(newUser);

    await expect(repository.findByIds([])).resolves.toEqual([]);
  });
});
