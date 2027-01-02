/**
 * The rules of the candidate shortlist page that need no browser or server.
 *
 * The backend enforces all of them again; these only decide what to show and
 * which idempotency key a request carries.
 */

import type { ShortlistCandidate, ShortlistStatus } from "./api";

/** Confirmation 1 accepts 8 to 12 selected places. */
export const MIN_SELECTED = 8;
export const MAX_SELECTED = 12;

/** The answer of the last action on the page. */
export interface ShortlistActionState {
  readonly error: string | null;
  /** True when the rows on screen may no longer be the stored ones. */
  readonly requiresReload: boolean;
  /** True when the request may still have succeeded on the server. */
  readonly uncertain: boolean;
}

export const initialShortlistActionState: ShortlistActionState = {
  error: null,
  requiresReload: false,
  uncertain: false,
};

export function selectedCount(
  candidates: readonly ShortlistCandidate[],
): number {
  return candidates.filter((candidate) => candidate.selection).length;
}

/** Why the list cannot be confirmed yet, or `null`. */
export function confirmBlocker(count: number): string | null {
  if (count < MIN_SELECTED) {
    return `Cần giữ ít nhất ${MIN_SELECTED} địa điểm: hãy khôi phục thêm ${MIN_SELECTED - count} địa điểm.`;
  }

  if (count > MAX_SELECTED) {
    return `Chỉ được giữ tối đa ${MAX_SELECTED} địa điểm: hãy bỏ bớt ${count - MAX_SELECTED} địa điểm.`;
  }

  return null;
}

/**
 * The key of Confirmation 1, derived from the ETag being confirmed.
 *
 * The backend fingerprints the request by that ETag, so the same version must
 * reuse the same key and a changed list must get another one. Deriving it
 * gives both, even after the page is reloaded.
 */
export function confirmationKey(etag: string): string {
  return `confirm-${etag.replace(/"/g, "")}`;
}

/**
 * The key of schedule generation, one per run.
 *
 * A shortlist has exactly one schedule, and after a failure only the original
 * key may retry. A random key would be lost on reload and leave the run stuck.
 */
export function scheduleKey(runId: string): string {
  return `schedule-${runId.toLowerCase()}`;
}

/** What the page offers in each state. */
export type ShortlistStep =
  | "collecting"
  | "collection-failed"
  | "choose"
  | "schedule"
  | "generating"
  | "retry-schedule"
  | "done";

export function stepOf(status: ShortlistStatus): ShortlistStep {
  switch (status) {
    case "COLLECTING":
      return "collecting";
    case "COLLECTION_FAILED":
      return "collection-failed";
    case "READY":
      return "choose";
    case "CONFIRMED":
      return "schedule";
    case "SCHEDULE_GENERATING":
      return "generating";
    case "SCHEDULE_FAILED":
      return "retry-schedule";
    case "SCHEDULE_GENERATED":
      return "done";
  }
}

/**
 * The display name of each participant alias.
 *
 * It mirrors the backend's `buildParticipantAliases`: the caller is `me`, and
 * the other active members are `m1`, `m2`… in ascending user id order.
 */
export function participantNames(
  callerId: string | null,
  members: readonly {
    readonly userId: string;
    readonly displayName: string;
    readonly status: string;
  }[],
): ReadonlyMap<string, string> {
  const names = new Map([["me", "Bạn"]]);

  // Without the caller's id the other aliases cannot be told apart, and a
  // wrong name next to a score is worse than a neutral label.
  if (callerId === null) {
    return names;
  }

  members
    .filter(
      (member) => member.status === "active" && member.userId !== callerId,
    )
    .sort((left, right) =>
      left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0,
    )
    .forEach((member, index) => {
      names.set(`m${index + 1}`, member.displayName);
    });

  return names;
}

/** One participant's score and reason, in alias order with the caller first. */
export function opinionsOf(
  candidate: ShortlistCandidate,
  names: ReadonlyMap<string, string>,
): readonly {
  readonly alias: string;
  readonly name: string;
  readonly score: number;
  readonly reason: string;
}[] {
  const order = (alias: string): number =>
    alias === "me" ? 0 : Number(alias.slice(1));

  return Object.entries(candidate.scores)
    .sort(([left], [right]) => order(left) - order(right))
    .map(([alias, score]) => ({
      alias,
      name: names.get(alias) ?? `Thành viên ${alias}`,
      score,
      reason: candidate.reasoning[alias] ?? "",
    }));
}
