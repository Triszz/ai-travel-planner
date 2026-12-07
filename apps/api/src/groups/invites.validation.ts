import { isGroupId } from './groups.validation.js';

/** 32 random bytes in base64url are exactly 43 characters. */
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A token of any other shape can never exist, so it is simply "not found". */
export function isInviteToken(value: string): boolean {
  return INVITE_TOKEN.test(value);
}

/** An invite id is a UUID, like a group id. */
export const isInviteId = isGroupId;
