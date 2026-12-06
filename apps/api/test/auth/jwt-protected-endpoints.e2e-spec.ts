import type { INestApplication } from '@nestjs/common';
import { exportSPKI, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthTestApp } from '../support/create-auth-test-app.js';
import { PROTECTED_ENDPOINTS } from '../support/protected-endpoints.js';

/**
 * Contract: groups-contract.md, section 2 and test matrix JWT-01 .. JWT-07, JWT-10, JWT-11.
 * (JWT-08 and JWT-09 need the group endpoints and are added with them.)
 *
 * Every protected endpoint is run against every kind of invalid token, with
 * the REAL verifier and REAL signing keys.
 */

interface TokenContext {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  issuer: string;
  audience: string;
}

interface SignOptions {
  exp?: string | number;
  iss?: string;
  aud?: string;
}

function sign(
  context: TokenContext,
  key: CryptoKey,
  options: SignOptions = {},
): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject('user-1')
    .setIssuer(options.iss ?? context.issuer)
    .setAudience(options.aud ?? context.audience)
    .setIssuedAt()
    .setExpirationTime(options.exp ?? '1h')
    .sign(key);
}

interface InvalidTokenCase {
  name: string;
  build: (context: TokenContext) => Promise<string>;
}

const INVALID_TOKEN_CASES: InvalidTokenCase[] = [
  {
    name: 'JWT-03: a string that is not a JWT',
    build: async () => 'definitely-not-a-jwt',
  },
  { name: 'JWT-03: two dots and nothing else', build: async () => '..' },
  {
    name: 'JWT-04: signed with another RSA key',
    build: async (context) =>
      sign(context, (await generateKeyPair('RS256')).privateKey),
  },
  {
    name: 'JWT-05: alg none',
    build: async (context) =>
      new UnsecuredJWT({})
        .setSubject('user-1')
        .setIssuer(context.issuer)
        .setAudience(context.audience)
        .setExpirationTime('1h')
        .encode(),
  },
  {
    name: 'JWT-05: HS256 using the public key as the secret',
    build: async (context) =>
      new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject('user-1')
        .setIssuer(context.issuer)
        .setAudience(context.audience)
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode(await exportSPKI(context.publicKey))),
  },
  {
    name: 'JWT-06: expired a minute ago',
    build: async (context) =>
      sign(context, context.privateKey, {
        exp: Math.floor(Date.now() / 1000) - 60,
      }),
  },
  {
    name: 'JWT-07: wrong issuer',
    build: async (context) =>
      sign(context, context.privateKey, { iss: 'urn:someone-else' }),
  },
  {
    name: 'JWT-07: wrong audience',
    build: async (context) =>
      sign(context, context.privateKey, { aud: 'another-api' }),
  },
];

function expectUnauthenticated(response: request.Response) {
  expect(response.status).toBe(401);
  expect(response.headers['content-type']).toMatch(
    /application\/problem\+json/,
  );
  expect(response.headers['www-authenticate']).toBe('Bearer');
  expect(response.body.type).toBe(
    'urn:ai-travel-planner:problems:unauthenticated',
  );
  expect(response.body.code).toBe('UNAUTHENTICATED');
}

describe('invalid access tokens on protected endpoints', () => {
  let app: INestApplication;
  let close: () => Promise<void>;
  let context: TokenContext;

  beforeAll(async () => {
    const created = await createAuthTestApp();

    app = created.app;
    close = created.close;
    context = {
      privateKey: created.privateKey,
      publicKey: created.publicKey,
      issuer: created.issuer,
      audience: created.audience,
    };
  });

  afterAll(async () => {
    await close();
  });

  describe.each(PROTECTED_ENDPOINTS)('$name', (endpoint) => {
    function call() {
      return request(app.getHttpServer())[endpoint.method](endpoint.path);
    }

    it('control: a valid token is NOT rejected with 401 (so the cases below are meaningful)', async () => {
      const token = await sign(context, context.privateKey);

      const response = await call()
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json')
        .set('Idempotency-Key', 'control-key')
        .set('If-Match', '"revision-1"');

      expect(response.status).not.toBe(401);
    });

    it('JWT-01: no Authorization header', async () => {
      expectUnauthenticated(await call());
    });

    it.each([
      ['Basic scheme', 'Basic dXNlcjpwYXNz'],
      ['Bearer with no token', 'Bearer'],
      ['Bearer followed by spaces only', 'Bearer    '],
      ['a bare token without the scheme', 'abc.def.ghi'],
    ])('JWT-02: %s', async (_name, header) => {
      expectUnauthenticated(await call().set('Authorization', header));
    });

    it.each(INVALID_TOKEN_CASES)('$name', async ({ build }) => {
      const token = await build(context);

      expectUnauthenticated(
        await call().set('Authorization', `Bearer ${token}`),
      );
    });
  });

  it('JWT-11: every kind of invalid token gets the same body, so a caller cannot tell which check failed', async () => {
    const endpoint = PROTECTED_ENDPOINTS[0];
    const bodies = new Set<string>();

    for (const { build } of INVALID_TOKEN_CASES) {
      const token = await build(context);
      const response = await request(app.getHttpServer())
        [endpoint.method](endpoint.path)
        .set('Authorization', `Bearer ${token}`);

      const { traceId: _traceId, ...stable } = response.body as Record<
        string,
        unknown
      >;

      bodies.add(JSON.stringify(stable));
    }

    expect(bodies.size).toBe(1);
    expect([...bodies][0]).toContain('unauthenticated');
  });

  describe('JWT-10: register and login ignore the Authorization header', () => {
    it('register works with a garbage token', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .set('Authorization', 'Bearer garbage')
        .send({
          email: 'jwt10@example.com',
          password: 'correct-horse',
          displayName: 'Jwt Ten',
        });

      expect(response.status).toBe(201);
    });

    it('login works with a wrong scheme', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Authorization', 'Basic Zm9vOmJhcg==')
        .send({ email: 'jwt10@example.com', password: 'correct-horse' });

      expect(response.status).toBe(200);
    });
  });
});
