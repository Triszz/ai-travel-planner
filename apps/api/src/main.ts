import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ACCESS_TOKEN_ISSUER } from './auth/access-token-issuer.js';
import type { LazyAccessTokenIssuer } from './auth/lazy-access-token.issuer.js';
import { configureApp } from './configure-app.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
  });

  configureApp(app);

  // Refuse to start with a missing or invalid signing key, instead of failing
  // on the first login.
  await app.get<LazyAccessTokenIssuer>(ACCESS_TOKEN_ISSUER).warmUp();

  await app.listen(process.env.PORT ?? 3001);
}

await bootstrap();
