import { Module } from '@nestjs/common';
import { importSPKI } from 'jose';

import {
  ACCESS_TOKEN_VERIFIER,
  type AccessTokenVerifier,
} from './access-token-verifier.js';
import { JwtAccessTokenVerifier } from './jwt-access-token.verifier.js';
import {
  ACCESS_TOKEN_ISSUER,
  type AccessTokenIssuer,
} from './access-token-issuer.js';
import { createAccessTokenIssuerFromEnv } from './access-token-issuer.config.js';
import { AuthController } from './auth.controller.js';
import { LazyAccessTokenIssuer } from './lazy-access-token.issuer.js';
import { AuthService } from './auth.service.js';
import { scryptPasswordHasher } from './password-hasher.js';
import { InMemoryUserRepository } from './users/in-memory-user.repository.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from './users/user.repository.js';

@Module({
  controllers: [AuthController],
  providers: [
    {
      provide: USER_REPOSITORY,
      useFactory: (): UserRepository => new InMemoryUserRepository(),
    },
    {
      provide: ACCESS_TOKEN_ISSUER,
      // Lazy: the signing key is read on first use, so applications and
      // tests that never issue a token boot without it.
      useFactory: (): AccessTokenIssuer =>
        new LazyAccessTokenIssuer(() =>
          createAccessTokenIssuerFromEnv(process.env),
        ),
    },
    {
      provide: AuthService,
      useFactory: (users: UserRepository, issuer: AccessTokenIssuer) =>
        new AuthService({ users, hasher: scryptPasswordHasher, issuer }),
      inject: [USER_REPOSITORY, ACCESS_TOKEN_ISSUER],
    },
    {
      provide: ACCESS_TOKEN_VERIFIER,
      useFactory: async (): Promise<AccessTokenVerifier> => {
        const publicKeyValue = process.env.JWT_PUBLIC_KEY;
        const issuer = process.env.JWT_ISSUER;
        const audience = process.env.JWT_AUDIENCE;

        if (!publicKeyValue || !issuer || !audience) {
          throw new Error(
            'Missing required JWT configuration: JWT_PUBLIC_KEY, JWT_ISSUER, JWT_AUDIENCE',
          );
        }

        const publicKey = await importSPKI(
          publicKeyValue.replace(/\\n/g, '\n'),
          'RS256',
        );

        return new JwtAccessTokenVerifier({
          publicKey,
          issuer,
          audience,
        });
      },
    },
  ],
  exports: [ACCESS_TOKEN_VERIFIER],
})
export class AuthModule {}
