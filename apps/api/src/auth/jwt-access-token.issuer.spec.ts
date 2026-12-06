import { decodeJwt, decodeProtectedHeader, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';

import { InvalidAccessTokenError } from './invalid-access-token.error.js';
import { JwtAccessTokenIssuer } from './jwt-access-token.issuer.js';
import { JwtAccessTokenVerifier } from './jwt-access-token.verifier.js';

const issuerName = 'urn:ai-travel-planner:auth';
const audience = 'ai-travel-planner-api';

async function createIssuer(
  overrides: { ttlSeconds?: number; now?: Date } = {},
) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const now = overrides.now ?? new Date();

  const issuer = new JwtAccessTokenIssuer({
    privateKey,
    issuer: issuerName,
    audience,
    ttlSeconds: overrides.ttlSeconds ?? 43_200,
    now: () => now,
  });

  return { issuer, publicKey, privateKey, now };
}

describe('JwtAccessTokenIssuer', () => {
  it('ISS-01: issues a token the existing verifier accepts, with sub = user id', async () => {
    const { issuer, publicKey } = await createIssuer();
    const verifier = new JwtAccessTokenVerifier({
      publicKey,
      issuer: issuerName,
      audience,
    });

    const { accessToken } = await issuer.issue('user-123');

    await expect(verifier.verify(accessToken)).resolves.toEqual({
      userId: 'user-123',
    });
  });

  it('ISS-02: signs with RS256', async () => {
    const { issuer } = await createIssuer();

    const { accessToken } = await issuer.issue('user-123');

    expect(decodeProtectedHeader(accessToken).alg).toBe('RS256');
  });

  it('ISS-03: sets issuer, audience, iat and exp from the injected clock', async () => {
    const now = new Date('2026-12-07T03:00:00.000Z');
    const { issuer } = await createIssuer({ now, ttlSeconds: 3_600 });

    const { accessToken } = await issuer.issue('user-123');
    const claims = decodeJwt(accessToken);
    const issuedAt = Math.floor(now.getTime() / 1000);

    expect(claims.iss).toBe(issuerName);
    expect(claims.aud).toBe(audience);
    expect(claims.iat).toBe(issuedAt);
    expect(claims.exp).toBe(issuedAt + 3_600);
  });

  it('ISS-04: returns expiresIn in seconds, equal to the ttl', async () => {
    const { issuer } = await createIssuer({ ttlSeconds: 43_200 });

    await expect(issuer.issue('user-123')).resolves.toMatchObject({
      expiresIn: 43_200,
    });
  });

  it('ISS-05: puts nothing but the standard claims in the token (no email, no name)', async () => {
    const { issuer } = await createIssuer();

    const { accessToken } = await issuer.issue('user-123');

    expect(Object.keys(decodeJwt(accessToken)).sort()).toEqual([
      'aud',
      'exp',
      'iat',
      'iss',
      'sub',
    ]);
  });

  it('ISS-06: a token issued in the past is rejected by the verifier once expired', async () => {
    const now = new Date(Date.now() - 2 * 3_600 * 1000);
    const { issuer, publicKey } = await createIssuer({
      now,
      ttlSeconds: 3_600,
    });
    const verifier = new JwtAccessTokenVerifier({
      publicKey,
      issuer: issuerName,
      audience,
    });

    const { accessToken } = await issuer.issue('user-123');

    await expect(verifier.verify(accessToken)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it('ISS-07: tokens signed by this issuer are rejected by a verifier with another public key', async () => {
    const { issuer } = await createIssuer();
    const other = await generateKeyPair('RS256');
    const verifier = new JwtAccessTokenVerifier({
      publicKey: other.publicKey,
      issuer: issuerName,
      audience,
    });

    const { accessToken } = await issuer.issue('user-123');

    await expect(verifier.verify(accessToken)).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  it.each([
    ['an empty user id', ''],
    ['a blank user id', '   '],
  ])('ISS-08: refuses to issue a token for %s', async (_name, userId) => {
    const { issuer } = await createIssuer();

    await expect(issuer.issue(userId)).rejects.toThrow(/user id/i);
  });
});
