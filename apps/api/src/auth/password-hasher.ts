export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

export async function hashPassword(_password: string): Promise<string> {
  throw new Error('not implemented');
}

export async function verifyPassword(
  _password: string,
  _stored: string,
): Promise<boolean> {
  throw new Error('not implemented');
}

export const scryptPasswordHasher: PasswordHasher = {
  hash: hashPassword,
  verify: verifyPassword,
};
