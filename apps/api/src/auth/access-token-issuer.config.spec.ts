import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';

import { createAccessTokenIssuerFromEnv } from './access-token-issuer.config.js';
import { JwtAccessTokenVerifier } from './jwt-access-token.verifier.js';

async function createEnv(extra: Record<string, string | undefined> = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true,
  });

  return {
    publicKey,
    env: {
      JWT_PRIVATE_KEY: await exportPKCS8(privateKey),
      JWT_ISSUER: 'urn:ai-travel-planner:auth',
      JWT_AUDIENCE: 'ai-travel-planner-api',
      ...extra,
    } as Record<string, string | undefined>,
    publicPem: await exportSPKI(publicKey),
  };
}

describe('createAccessTokenIssuerFromEnv', () => {
  it('CFG-01: builds an issuer whose tokens verify with the matching public key', async () => {
    const { env, publicKey } = await createEnv();
    const issuer = await createAccessTokenIssuerFromEnv(env);
    const verifier = new JwtAccessTokenVerifier({
      publicKey,
      issuer: 'urn:ai-travel-planner:auth',
      audience: 'ai-travel-planner-api',
    });

    const { accessToken } = await issuer.issue('user-1');

    await expect(verifier.verify(accessToken)).resolves.toEqual({
      userId: 'user-1',
    });
  });

  it('CFG-02: accepts a key written on one line with escaped newlines', async () => {
    const { env } = await createEnv();
    const oneLine = {
      ...env,
      JWT_PRIVATE_KEY: env.JWT_PRIVATE_KEY?.trim().replace(/\n/g, '\\n'),
    };

    const issuer = await createAccessTokenIssuerFromEnv(oneLine);

    await expect(issuer.issue('user-1')).resolves.toHaveProperty('accessToken');
  });

  it('CFG-03: the default lifetime is 12 hours (43200 seconds)', async () => {
    const { env } = await createEnv();
    const issuer = await createAccessTokenIssuerFromEnv(env);

    await expect(issuer.issue('user-1')).resolves.toMatchObject({
      expiresIn: 43_200,
    });
  });

  it('CFG-04: JWT_ACCESS_TTL_SECONDS overrides the lifetime', async () => {
    const { env } = await createEnv({ JWT_ACCESS_TTL_SECONDS: '900' });
    const issuer = await createAccessTokenIssuerFromEnv(env);

    await expect(issuer.issue('user-1')).resolves.toMatchObject({
      expiresIn: 900,
    });
  });

  it.each(['JWT_PRIVATE_KEY', 'JWT_ISSUER', 'JWT_AUDIENCE'])(
    'CFG-05: fails at start-up, naming the variable, when %s is missing',
    async (name) => {
      const { env } = await createEnv({ [name]: undefined });

      await expect(createAccessTokenIssuerFromEnv(env)).rejects.toThrow(name);
    },
  );

  it.each(['', '   ', 'abc', '0', '-5', '1.5', '604801'])(
    'CFG-06: rejects the lifetime %j',
    async (ttl) => {
      const { env } = await createEnv({ JWT_ACCESS_TTL_SECONDS: ttl });

      await expect(createAccessTokenIssuerFromEnv(env)).rejects.toThrow(
        'JWT_ACCESS_TTL_SECONDS',
      );
    },
  );

  it('CFG-07: the error message never contains the private key', async () => {
    const { env } = await createEnv({ JWT_ISSUER: undefined });

    const error = await createAccessTokenIssuerFromEnv(env).catch(
      (caught: unknown) => caught,
    );

    expect(String(error)).toContain('JWT_ISSUER');
    expect(String(error)).not.toContain('PRIVATE KEY');
  });

  it('CFG-08: rejects a value that is not a private key, without echoing it', async () => {
    const { env } = await createEnv({ JWT_PRIVATE_KEY: 'not-a-key-secret' });

    const error = await createAccessTokenIssuerFromEnv(env).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('JWT_PRIVATE_KEY');
    expect(String(error)).not.toContain('not-a-key-secret');
  });
});
