import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { JwtAccessTokenVerifier } from '../../src/auth/jwt-access-token.verifier.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

const account = {
  email: 'linh@example.com',
  password: 'correct-horse',
  displayName: 'Linh',
};

describe('POST /api/v1/auth/login', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let verifier: JwtAccessTokenVerifier;
  let userId: string;

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    verifier = new JwtAccessTokenVerifier({
      publicKey: created.publicKey,
      issuer: created.issuer,
      audience: created.audience,
    });

    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(account);

    userId = registered.body.user.id;
  });

  afterAll(async () => {
    await close();
  });

  function login(payload: unknown) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(payload as object);
  }

  /** The parts of a problem that must not differ between two failures. */
  function stable(body: Record<string, unknown>) {
    const { traceId: _traceId, ...rest } = body;

    return rest;
  }

  it('AUTH-10: the right email and password return 200 and a token for that user', async () => {
    const response = await login({
      email: account.email,
      password: account.password,
    });

    expect(response.status).toBe(200);
    expect(response.body.expiresIn).toBe(43_200);
    expect(Object.keys(response.body).sort()).toEqual([
      'accessToken',
      'expiresIn',
    ]);
    await expect(verifier.verify(response.body.accessToken)).resolves.toEqual({
      userId,
    });
  });

  it('AUTH-11: the email is matched without regard to case or surrounding spaces', async () => {
    const response = await login({
      email: '  LINH@Example.com ',
      password: account.password,
    });

    expect(response.status).toBe(200);
  });

  it('AUTH-03: a wrong password is 401 invalid-credentials', async () => {
    const response = await login({
      email: account.email,
      password: 'wrong-password',
    });

    expect(response.status).toBe(401);
    expect(response.headers['content-type']).toMatch(
      /application\/problem\+json/,
    );
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:invalid-credentials',
    );
    expect(response.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('AUTH-04: an unknown email gets exactly the same response as a wrong password', async () => {
    const wrongPassword = await login({
      email: account.email,
      password: 'wrong-password',
    });
    const unknownEmail = await login({
      email: 'nobody@example.com',
      password: 'wrong-password',
    });

    expect(unknownEmail.status).toBe(wrongPassword.status);
    expect(unknownEmail.headers['content-type']).toBe(
      wrongPassword.headers['content-type'],
    );
    expect(stable(unknownEmail.body)).toEqual(stable(wrongPassword.body));
  });

  it('AUTH-12: a failed login returns no token', async () => {
    const response = await login({
      email: account.email,
      password: 'wrong-password',
    });

    expect(response.body.accessToken).toBeUndefined();
  });

  it.each([
    ['no email', { password: 'x' }],
    ['no password', { email: 'a@b.co' }],
    ['an empty password', { email: 'a@b.co', password: '' }],
    [
      'a 129 character password',
      { email: 'a@b.co', password: 'a'.repeat(129) },
    ],
    ['an email that is a number', { email: 5, password: 'x' }],
  ])('AUTH-13: %s is 400 invalid-request-body', async (_name, payload) => {
    const response = await login(payload);

    expect(response.status).toBe(400);
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:invalid-request-body',
    );
  });

  it('AUTH-14: the token from login is accepted by a protected endpoint', async () => {
    const issued = await login({
      email: account.email,
      password: account.password,
    });

    const response = await request(app.getHttpServer())
      .post('/api/v1/plans/550e8400-e29b-41d4-a716-446655440000/save')
      .set('Authorization', `Bearer ${issued.body.accessToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', 'login-token-check')
      .set('If-Match', '"revision-1"');

    // The guard let the request through; the plan simply does not exist.
    expect(response.status).toBe(404);
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:plan-not-found',
    );
  });
});
