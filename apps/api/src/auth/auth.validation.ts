export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export function parseRegisterBody(_body: unknown): RegisterInput {
  throw new Error('not implemented');
}

export function parseLoginBody(_body: unknown): LoginInput {
  throw new Error('not implemented');
}
