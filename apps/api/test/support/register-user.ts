import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export interface RegisteredUser {
  userId: string;
  displayName: string;
  token: string;
  /** `Authorization` header value. */
  bearer: string;
}

let counter = 0;

/** Registers a new account through the real endpoint and returns its token. */
export async function registerUser(
  app: INestApplication,
  displayName: string,
): Promise<RegisteredUser> {
  counter += 1;

  const response = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({
      email: `${displayName.toLowerCase()}.${counter}@example.com`,
      password: 'correct-horse',
      displayName,
    });

  if (response.status !== 201) {
    throw new Error(`Could not register ${displayName}: ${response.status}`);
  }

  return {
    userId: response.body.user.id,
    displayName,
    token: response.body.accessToken,
    bearer: `Bearer ${response.body.accessToken}`,
  };
}
