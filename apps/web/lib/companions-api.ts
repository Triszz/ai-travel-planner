/**
 * Travel Companions client (S10).
 *
 * The browser never decides who the caller is: every call carries the
 * http-only session token, and the API resolves the member from it. Nothing
 * here sends a user id for the caller, only the target of a block or report.
 */

export interface CompanionState {
  readonly optedIn: boolean;
  readonly optedInAt: string | null;
}

export interface CompanionCandidate {
  readonly userId: string;
  readonly displayName: string;
  readonly score: number;
  readonly sharedInterests: readonly string[];
  readonly explanation: string;
}

export interface CompanionCandidateList {
  readonly items: readonly CompanionCandidate[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface CompanionBlock {
  readonly userId: string;
  readonly displayName: string;
  readonly createdAt: string;
}

export const COMPANION_REPORT_CATEGORIES = [
  "harassment",
  "spam",
  "impersonation",
  "inappropriate",
  "other",
] as const;

export type CompanionReportCategory =
  (typeof COMPANION_REPORT_CATEGORIES)[number];

export interface CompanionReport {
  readonly id: string;
  readonly reportedUserId: string;
  readonly category: CompanionReportCategory;
  readonly detail: string;
  readonly createdAt: string;
}

function apiUrl(): string {
  const value = process.env.NEXT_PUBLIC_API_URL;

  return value === undefined || value.trim() === ""
    ? "http://127.0.0.1:3001"
    : value.replace(/\/+$/, "");
}

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = "Yêu cầu không thành công.";

    try {
      const body = (await response.json()) as Record<string, unknown>;

      if (typeof body.detail === "string") {
        detail = body.detail;
      }
    } catch {
      // A proxy or a crashed server may answer without JSON; keep the status.
    }

    throw new Error(`${response.status}: ${detail}`);
  }

  return (await response.json()) as T;
}

function authorized(token: string, init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers);

  headers.set("Authorization", `Bearer ${token}`);

  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  return { ...init, headers, cache: "no-store" };
}

export async function getCompanionState(
  token: string,
): Promise<CompanionState> {
  return parse(
    await fetch(`${apiUrl()}/api/v1/companions/me`, authorized(token)),
  );
}

export async function optInCompanions(token: string): Promise<CompanionState> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/me/opt-in`,
      authorized(token, { method: "PUT" }),
    ),
  );
}

export async function optOutCompanions(token: string): Promise<CompanionState> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/me/opt-in`,
      authorized(token, { method: "DELETE" }),
    ),
  );
}

export async function listCompanionCandidates(
  token: string,
  query: { limit?: number; offset?: number } = {},
): Promise<CompanionCandidateList> {
  const params = new URLSearchParams();

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined) {
    params.set("offset", String(query.offset));
  }
  const suffix = params.size === 0 ? "" : `?${params.toString()}`;

  return parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/candidates${suffix}`,
      authorized(token),
    ),
  );
}

export async function listCompanionBlocks(
  token: string,
): Promise<readonly CompanionBlock[]> {
  return parse(
    await fetch(`${apiUrl()}/api/v1/companions/blocks`, authorized(token)),
  );
}

export async function blockCompanion(
  token: string,
  userId: string,
): Promise<void> {
  await parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/blocks/${encodeURIComponent(userId)}`,
      authorized(token, { method: "PUT" }),
    ),
  );
}

export async function unblockCompanion(
  token: string,
  userId: string,
): Promise<void> {
  await parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/blocks/${encodeURIComponent(userId)}`,
      authorized(token, { method: "DELETE" }),
    ),
  );
}

export async function listMyCompanionReports(
  token: string,
): Promise<readonly CompanionReport[]> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/reports/mine`,
      authorized(token),
    ),
  );
}

export async function reportCompanion(
  token: string,
  input: {
    readonly userId: string;
    readonly category: CompanionReportCategory;
    readonly detail: string;
  },
): Promise<CompanionReport> {
  return parse(
    await fetch(
      `${apiUrl()}/api/v1/companions/reports`,
      authorized(token, { method: "POST", body: JSON.stringify(input) }),
    ),
  );
}
