import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { JwtAccessTokenVerifier } from '../../src/auth/jwt-access-token.verifier.js';
import { createAuthTestApp } from '../support/create-auth-test-app.js';

describe('POST /api/v1/auth/register', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let verifier: JwtAccessTokenVerifier;
  let counter = 0;

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    verifier = new JwtAccessTokenVerifier({
      publicKey: created.publicKey,
      issuer: created.issuer,
      audience: created.audience,
    });
  });

  afterAll(async () => {
    await close();
  });

  function body(overrides: Record<string, unknown> = {}) {
    counter += 1;

    return {
      email: `member${counter}@example.com`,
      password: 'correct-horse',
      displayName: `Member ${counter}`,
      ...overrides,
    };
  }

  function register(payload: unknown) {
    return request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(payload as object);
  }

  it('AUTH-01: registers a user and returns the user and a token that verifies', async () => {
    const payload = body();

    const response = await register(payload);

    expect(response.status).toBe(201);
    expect(response.body.user.displayName).toBe(payload.displayName);
    expect(typeof response.body.user.id).toBe('string');
    expect(response.body.expiresIn).toBe(43_200);
    await expect(verifier.verify(response.body.accessToken)).resolves.toEqual({
      userId: response.body.user.id,
    });
  });

  it('AUTH-01b: the response never contains the password, a hash or the email', async () => {
    const payload = body();

    const response = await register(payload);

    expect(Object.keys(response.body).sort()).toEqual([
      'accessToken',
      'expiresIn',
      'user',
    ]);
    expect(Object.keys(response.body.user).sort()).toEqual([
      'displayName',
      'id',
    ]);
    expect(JSON.stringify(response.body)).not.toContain(payload.password);
    expect(JSON.stringify(response.body)).not.toContain(payload.email);
  });

  it('AUTH-02: registering an email that is already used is 409 email-taken', async () => {
    const payload = body();
    await register(payload);

    const response = await register({
      ...payload,
      displayName: 'Someone else',
    });

    expect(response.status).toBe(409);
    expect(response.headers['content-type']).toMatch(
      /application\/problem\+json/,
    );
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:email-taken',
    );
    expect(response.body.code).toBe('EMAIL_TAKEN');
  });

  it('AUTH-05: the same email in another case, or with spaces, is the same account', async () => {
    const payload = body({ email: 'case.test@example.com' });
    await register(payload);

    const upper = await register({
      ...payload,
      email: 'CASE.Test@Example.com',
    });
    const padded = await register({
      ...payload,
      email: ' case.test@example.com ',
    });

    expect(upper.status).toBe(409);
    expect(padded.status).toBe(409);
  });

  it('AUTH-06: a client cannot choose its own user id or role (extra fields are ignored)', async () => {
    const response = await register(
      body({ id: 'attacker-chosen-id', role: 'admin', userId: 'x' }),
    );

    expect(response.status).toBe(201);
    expect(response.body.user.id).not.toBe('attacker-chosen-id');
    await expect(verifier.verify(response.body.accessToken)).resolves.toEqual({
      userId: response.body.user.id,
    });
  });

  it.each([
    ['an email without @', { email: 'not-an-email' }],
    ['no email', { email: undefined }],
    ['a 7 character password', { password: 'abcdefg' }],
    ['a 129 character password', { password: 'a'.repeat(129) }],
    ['no password', { password: undefined }],
    ['an empty display name', { displayName: '   ' }],
    ['a 51 character display name', { displayName: 'a'.repeat(51) }],
    ['no display name', { displayName: undefined }],
  ])('AUTH-07: %s is 400 invalid-request-body', async (_name, overrides) => {
    const response = await register(body(overrides));

    expect(response.status).toBe(400);
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:invalid-request-body',
    );
  });

  it('AUTH-08: a body that is not JSON is 400 invalid-request-body', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Content-Type', 'application/json')
      .send('{"email": ');

    expect(response.status).toBe(400);
    expect(response.body.type).toBe(
      'urn:ai-travel-planner:problems:invalid-request-body',
    );
  });

  it('AUTH-09: an invalid registration creates no account (the email is still free)', async () => {
    const payload = body({ email: 'still.free@example.com' });

    const rejected = await register({ ...payload, password: 'short' });
    const accepted = await register(payload);

    expect(rejected.status).toBe(400);
    expect(accepted.status).toBe(201);
  });
});
