import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const STORED_FORMAT = /^([0-9a-f]{32}):([0-9a-f]{128})$/;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

/** Returns `<salt hex>:<hash hex>` using scrypt with a random per-password salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt);

  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

/** A stored value in any other shape is simply "not a match", never an error. */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const match = STORED_FORMAT.exec(stored);

  if (!match) {
    return false;
  }

  const expected = Buffer.from(match[2], 'hex');
  const actual = await derive(password, Buffer.from(match[1], 'hex'));

  return timingSafeEqual(expected, actual);
}

export const scryptPasswordHasher: PasswordHasher = {
  hash: hashPassword,
  verify: verifyPassword,
};
