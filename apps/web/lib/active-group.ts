import { cookies } from "next/headers";

import { listGroups } from "./api";
import type { GroupListItem } from "./api";
import { resolveActiveGroup } from "./group-selection";
import type { GroupChoice } from "./group-selection";

/**
 * The active group of this browser, as a cookie.
 *
 * It is a preference, not a permission: the value is only ever compared with
 * the groups the API returns for the current session (see `loadActiveGroup`),
 * and the backend re-checks membership on every request that carries it.
 */

const COOKIE_NAME = "atp_active_group";

export async function readActiveGroupId(): Promise<string | null> {
  const store = await cookies();

  return store.get(COOKIE_NAME)?.value ?? null;
}

export async function setActiveGroupId(groupId: string): Promise<void> {
  const store = await cookies();

  store.set(COOKIE_NAME, groupId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    // A preference, not a session: it may outlive the token, and is checked
    // against the next session's groups anyway.
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearActiveGroupId(): Promise<void> {
  const store = await cookies();

  store.delete(COOKIE_NAME);
}

/**
 * The caller's groups and their resolved selection.
 *
 * The list is the authority: the stored id is kept only if the API still
 * returns it. A stale id is reported as stale, never replaced by another
 * group. This only reads: a page cannot write a cookie, so clearing a stale
 * selection is done by `clearActiveGroupId` from a server action.
 */
export async function loadActiveGroup(
  token: string,
): Promise<{ groups: readonly GroupListItem[]; choice: GroupChoice }> {
  const groups = await listGroups(token);
  const choice = resolveActiveGroup(await readActiveGroupId(), groups);

  return { groups, choice };
}
