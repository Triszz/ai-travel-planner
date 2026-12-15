/**
 * The active group: how it is chosen, checked and used.
 *
 * The selection is only a UI preference. It is stored in a cookie so the
 * server components can read it, but it is never an authorization source: the
 * API decides membership on every request, from the caller's session and the
 * database. A stale or forged id therefore only produces a "select again"
 * message, never access.
 *
 * The pure part lives here, apart from the cookie and the pages, so the rules
 * can be tested without a browser or a server.
 */

import type { GroupListItem } from "./api";

/** A group the user can plan for, with the caller's own view of it. */
export type GroupChoice =
  /** The stored id is one of the caller's groups. */
  | { readonly status: "selected"; readonly group: GroupListItem }
  /** Nothing was selected yet. */
  | { readonly status: "none" }
  /**
   * An id was stored, but it is not one of the caller's groups any more: the
   * group was deleted, or the caller left or was removed. It must be cleared,
   * never silently replaced by another group.
   */
  | { readonly status: "stale"; readonly groupId: string };

/**
 * Resolves a stored group id against the groups the API just returned.
 *
 * `groups` is the authoritative list (the API answered it for this session),
 * so an id that is not in it is stale, whatever the browser remembered.
 */
export function resolveActiveGroup(
  storedId: string | null,
  groups: readonly GroupListItem[],
): GroupChoice {
  if (storedId === null || storedId.trim() === "") {
    return { status: "none" };
  }

  const group = groups.find((candidate) => candidate.id === storedId);

  return group === undefined
    ? { status: "stale", groupId: storedId }
    : { status: "selected", group };
}

/**
 * The group id a planning request may carry, or `null` for an individual one.
 *
 * A stale selection never falls through to another group and is never sent:
 * the caller must pick a valid one first.
 */
export function groupIdForPlanning(choice: GroupChoice): string | null {
  return choice.status === "selected" ? choice.group.id : null;
}

/** A short Vietnamese sentence for why planning cannot use the selection. */
export function groupChoiceProblem(choice: GroupChoice): string | null {
  switch (choice.status) {
    case "stale":
      return "Nhóm đã chọn không còn trong danh sách nhóm của bạn (có thể bạn đã rời nhóm hoặc nhóm đã bị xoá). Hãy chọn lại một nhóm.";
    case "none":
      return "Chọn một nhóm trước khi lập lịch trình cho nhóm.";
    case "selected":
      return null;
  }
}

/** Whether `value` can be an invite token: 43 URL-safe characters. */
export function isInviteTokenShape(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value.trim());
}

/**
 * The invite token out of what the user pasted.
 *
 * The API only knows a bare token (`POST /invites/{token}/accept`), so a pasted
 * link is reduced to it: a `token` query parameter when there is one, else the
 * last path segment. Nothing is guessed: a value that does not have the token's
 * shape after that is rejected by the caller with the same message as an
 * expired one.
 */
export function inviteTokenFrom(input: string): string {
  const trimmed = input.trim();
  const [path = "", query = ""] = trimmed.split(/[?#]/);
  const fromQuery = new URLSearchParams(query).get("token") ?? "";
  const candidate =
    fromQuery !== ""
      ? fromQuery
      : (path
          .split("/")
          .filter((part) => part !== "")
          .at(-1) ?? "");

  return isInviteTokenShape(candidate) ? candidate.trim() : "";
}

/** The invite link the app itself uses, or `null` without a usable token. */
export function inviteLink(origin: string, token: string): string | null {
  if (!isInviteTokenShape(token)) {
    return null;
  }

  return `${origin.replace(/\/+$/, "")}/groups/join?token=${encodeURIComponent(token)}`;
}
