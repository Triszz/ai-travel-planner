import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthTestApp } from '../support/create-auth-test-app.js';

/**
 * Contract: PA#5 scope part S2 (accounts and the interests profile).
 *
 * Every case runs against the REAL authentication guard and the REAL token
 * verifier, with two distinct accounts, so "another member's profile" is a
 * real second identity and not a second request under one account.
 */

interface Account {
  readonly token: string;
  readonly email: string;
}

describe('member profile', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let mai: Account;
  let minh: Account;

  async function register(email: string, displayName: string) {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'correct-horse', displayName });

    expect(response.status).toBe(201);

    return { token: response.body.accessToken as string, email };
  }

  const getProfile = (token: string) =>
    request(app.getHttpServer())
      .get('/api/v1/me/profile')
      .set('Authorization', `Bearer ${token}`);

  const patchProfile = (token: string, body: unknown) =>
    request(app.getHttpServer())
      .patch('/api/v1/me/profile')
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    mai = await register('mai@example.com', 'Mai');
    minh = await register('minh@example.com', 'Minh');
  });

  afterAll(async () => {
    await close();
  });

  it('MP-01: a member with no saved profile gets an empty state, not an error', async () => {
    const response = await getProfile(mai.token);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ interests: [] });
  });

  it('MP-02: a member saves interests and reads them back', async () => {
    const saved = await patchProfile(mai.token, {
      interests: ['cafe', 'history'],
    });

    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ interests: ['cafe', 'history'] });

    // A separate read, as a reload would do.
    const read = await getProfile(mai.token);

    expect(read.body).toEqual({ interests: ['cafe', 'history'] });
  });

  it('MP-03: a save replaces the whole list, and an empty list clears it', async () => {
    await patchProfile(mai.token, { interests: ['food'] });
    expect((await getProfile(mai.token)).body).toEqual({ interests: ['food'] });

    await patchProfile(mai.token, { interests: [] });
    expect((await getProfile(mai.token)).body).toEqual({ interests: [] });
  });

  it('MP-04: another member sees only their own profile', async () => {
    await patchProfile(mai.token, { interests: ['art'] });

    // Minh has never saved anything, and Mai's interests must not appear.
    expect((await getProfile(minh.token)).body).toEqual({ interests: [] });

    await patchProfile(minh.token, { interests: ['nature'] });

    // Each keeps their own value.
    expect((await getProfile(mai.token)).body).toEqual({ interests: ['art'] });
    expect((await getProfile(minh.token)).body).toEqual({
      interests: ['nature'],
    });
  });

  it('MP-05: a user id in the body cannot redirect the write to another member', async () => {
    await patchProfile(mai.token, { interests: ['music'] });

    // The endpoint has no user id parameter; an attempt to smuggle one is
    // refused rather than ignored, so a client cannot believe it worked.
    const smuggled = await patchProfile(mai.token, {
      interests: ['shopping'],
      userId: 'someone-else',
    });

    expect(smuggled.status).toBe(400);
    // Mai's stored value is unchanged by the refused request.
    expect((await getProfile(mai.token)).body).toEqual({
      interests: ['music'],
    });
  });

  it('MP-06: invalid interests are refused and nothing is stored', async () => {
    await patchProfile(mai.token, { interests: ['view'] });

    for (const body of [
      { interests: ['not_a_real_interest'] },
      { interests: ['view', 'view'] },
      { interests: [1] },
      { interests: 'view' },
      {},
    ]) {
      const response = await patchProfile(mai.token, body);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('INVALID_REQUEST_BODY');
    }

    expect((await getProfile(mai.token)).body).toEqual({ interests: ['view'] });
  });

  it('MP-07: both routes require authentication', async () => {
    expect(
      (await request(app.getHttpServer()).get('/api/v1/me/profile')).status,
    ).toBe(401);

    expect(
      (
        await request(app.getHttpServer())
          .patch('/api/v1/me/profile')
          .send({ interests: [] })
      ).status,
    ).toBe(401);
  });
});
