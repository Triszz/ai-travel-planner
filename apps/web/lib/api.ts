/**
 * The client of the AI Travel Planner API.
 *
 * The base URL comes from `NEXT_PUBLIC_API_URL` and is a public value: it
 * never contains a credential. The database connection string stays on the
 * server and is never exposed to the browser.
 *
 * The bearer token is never read here from the browser: it is passed in by the
 * server-side caller (see `lib/session.ts`), which keeps it in an http-only
 * cookie.
 */

import { violationsOf } from "./problems";
import type { ViolationView } from "./problems";
import {
  PLANNING_FETCH_GRACE_SECONDS,
  PLANNING_TIMEOUT_SECONDS,
} from "./constants";

const DEFAULT_API_URL = "http://127.0.0.1:3001";

// The vocabularies live in `lib/constants.ts` and the formatters in
// `lib/format.ts`; they are re-exported here so existing pages keep importing
// them from one place.
export { PLACE_CATEGORIES, PRICE_LEVELS, WEEKDAYS } from "./constants";
export { formatVnd } from "./format";

/** The menu item kinds returned by the API. */
export type MenuItemKind = "ticket" | "food" | "drink" | "service";

/** The opening status of a place at the requested weekday and time. */
export interface OpeningStatus {
  readonly open: boolean;
  readonly weekday: string;
  readonly time: string;
  readonly closesAtMinute: number | null;
}

/** A verified external photograph reference from the shared dataset. */
export interface PlacePhoto {
  readonly page: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string | null;
}

/** A place as returned by the search endpoint. */
export interface PlaceSummary {
  readonly id: string;
  readonly name: string;
  readonly nameEn: string | null;
  readonly category: string;
  readonly categoryVi: string;
  readonly district: string;
  readonly address: string;
  readonly lat: number;
  readonly lon: number;
  readonly coordPrecision: string;
  readonly description: string;
  readonly indoorOutdoor: string;
  readonly ticketPriceVnd: number;
  readonly priceLevel: number;
  readonly typicalDurationMin: number;
  readonly openingHoursNote: string | null;
  readonly photos: readonly PlacePhoto[];
  readonly interests: readonly string[];
  readonly sources: readonly { url: string; covers: readonly string[] }[];
  readonly openingStatus?: OpeningStatus;
}

/** A menu item as returned by the detail endpoint. */
export interface MenuItem {
  readonly itemId: string;
  readonly placeId: string;
  readonly name: string;
  readonly kind: MenuItemKind;
  readonly priceVnd: number;
}

/** The opening hours of a place, as returned by the detail endpoint. */
export interface OpeningHoursDay {
  readonly weekday: string;
  readonly periods: readonly {
    readonly start: string;
    readonly end: string;
    readonly overnight: boolean;
  }[];
}

/** The response of the search endpoint. */
export interface PlaceSearchResponse {
  readonly items: readonly PlaceSummary[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

/** The response of the place detail endpoint. */
export interface PlaceDetailResponse {
  readonly place: PlaceSummary;
  readonly menuItems: readonly MenuItem[];
  readonly openingHours: readonly OpeningHoursDay[] | null;
  readonly eligible: boolean;
}

/** The filters of a place search. */
export interface PlaceSearchFilters {
  readonly category?: string;
  readonly district?: string;
  readonly weekday?: string;
  readonly time?: string;
  readonly priceLevel?: string;
  readonly limit?: string;
  readonly offset?: string;
}

/** One stop of a schedule, in the shape the backend accepts and returns. */
export interface ScheduleStop {
  readonly placeId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly selectedItems: readonly {
    readonly itemId: string;
    readonly quantity: number;
    readonly memberIds: readonly string[];
  }[];
}

export interface ScheduleDay {
  readonly date: string;
  readonly stops: readonly ScheduleStop[];
}

export interface Schedule {
  readonly days: readonly ScheduleDay[];
}

/** The cost preview of a draft, computed by the backend. */
export type CostPreview =
  | {
      readonly status: "computed";
      readonly currency: "VND";
      readonly groupTotal: number;
      /** `null` when the plan has no group budget to compare against. */
      readonly groupBudget: number | null;
      readonly lowestMemberSpendingCap: number | null;
      readonly memberSpending: readonly {
        readonly memberId: string;
        readonly amount: number;
        readonly withinCap: boolean;
      }[];
      readonly withinGroupBudget: boolean;
      readonly withinMemberCaps: boolean;
      readonly passed: boolean;
    }
  | { readonly status: "unavailable"; readonly reason: string };

/** The private draft between the agent run and Save. */
export interface PlanDraft {
  readonly planId: string;
  readonly groupId: string | null;
  /**
   * owner when the caller owns the plan, editor when an explicit per-plan
   * grant authorized this read. The API derives it from the session; it is not
   * a client-supplied role and does not grant Save or grant-administration.
   */
  readonly access: "owner" | "editor";
  readonly status: string;
  readonly revision: number;
  readonly etag: string;
  readonly schedule: Schedule;
  readonly cost: CostPreview;
}

/** One current editor grant, as returned to the plan owner. */
export interface PlanEditorView {
  readonly userId: string;
  readonly displayName: string;
  readonly status: string;
  readonly createdAt: string;
}

/** The owner-only current grant list of one plan. */
export interface PlanEditorsView {
  readonly planId: string;
  readonly editors: readonly PlanEditorView[];
}

/** The cost frozen into a saved schedule at the moment it was saved. */
export interface PublishedCost {
  readonly currency: "VND";
  readonly groupTotal: number;
  /** `null` when the plan had no group budget to compare against. */
  readonly groupBudget: number | null;
  readonly lowestMemberSpendingCap: number | null;
  readonly memberSpending: readonly {
    readonly memberId: string;
    readonly amount: number;
    readonly withinCap: boolean;
  }[];
  readonly withinGroupBudget: boolean;
  readonly withinMemberCaps: boolean;
}

/** One saved schedule of a group. */
export interface GroupPublication {
  readonly publicationId: string;
  readonly planId: string;
  readonly groupId: string;
  readonly planRevision: number;
  readonly publishedAt: string;
  readonly schedule: Schedule | null;
  /**
   * `null` for a saved schedule whose cost could not be read, and absent when
   * the API predates the field.
   */
  readonly cost?: PublishedCost | null;
}

/** The private draft of one agent run. */
export interface PlanningRunResult {
  readonly runId: string;
  readonly status: "completed" | "incomplete" | "failed";
  readonly draft: Schedule | null;
  readonly warnings: readonly string[];
  readonly limitReached: string | null;
  readonly toolCalls: number;
  readonly repairRounds: number;
  readonly validated: boolean;
}

/**
 * The response metadata worth keeping.
 *
 * Only fields a caller actually branches on are read, and nothing from the
 * request is kept: the `Authorization` header and the token are never part of
 * this structure, so it is safe to serialize, log or hand to a page.
 */
export interface ResponseMetadata {
  readonly status: number;
  /** The strong ETag of the plan revision or publication, when sent. */
  readonly etag: string | null;
  /** The URL of the created or existing resource, when sent. */
  readonly location: string | null;
  /** The raw `Idempotency-Replayed` header, `null` when absent. */
  readonly idempotencyReplayed: string | null;
  /** Seconds the server asks the client to wait, from `Retry-After`. */
  readonly retryAfter: string | null;
}

function readMetadata(response: Response): ResponseMetadata {
  return {
    status: response.status,
    etag: response.headers.get("etag"),
    location: response.headers.get("location"),
    idempotencyReplayed: response.headers.get("idempotency-replayed"),
    retryAfter: response.headers.get("retry-after"),
  };
}

/** Whether the response replayed an earlier completed request. */
export function isIdempotencyReplay(metadata: ResponseMetadata): boolean {
  return metadata.idempotencyReplayed?.toLowerCase() === "true";
}

/** The error thrown when the API answers with a problem details response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;
  /** The Problem Details members, kept apart from the extensions. */
  readonly type: string | null;
  readonly title: string | null;
  readonly detail: string | null;
  /** `ETag`, `Location`, `Idempotency-Replayed`, `Retry-After` of the error. */
  readonly metadata: ResponseMetadata;
  /** The validator violations of a `422`, already normalized. */
  readonly violations: readonly ViolationView[];
  /** The backend-computed cost of a `422 budget-exceeded`, when present. */
  readonly cost: Record<string, unknown> | null;
  /** The revision the error is about, when the backend names it. */
  readonly planRevision: number | null;

  constructor(
    status: number,
    code: string,
    detail: string,
    body: Record<string, unknown> = {},
    metadata: ResponseMetadata = {
      status,
      etag: null,
      location: null,
      idempotencyReplayed: null,
      retryAfter: null,
    },
  ) {
    super(detail);

    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.type = typeof body.type === "string" ? body.type : null;
    this.title = typeof body.title === "string" ? body.title : null;
    this.detail = typeof body.detail === "string" ? body.detail : null;
    this.metadata = metadata;
    this.violations = violationsOf(body);
    this.cost =
      typeof body.cost === "object" && body.cost !== null
        ? (body.cost as Record<string, unknown>)
        : null;
    this.planRevision =
      typeof body.planRevision === "number" ? body.planRevision : null;
  }
}

/**
 * The fetch was aborted because the request ran past its deadline.
 *
 * It is separate from `ApiError` because it is not an HTTP answer: no status,
 * no problem body, and no way to know from here whether the backend finished
 * the work. The caller must not retry on its own.
 */
export class RequestTimeoutError extends Error {
  /** The deadline that was exceeded, in seconds. */
  readonly timeoutSeconds: number;

  constructor(timeoutSeconds: number) {
    super(`The request exceeded its ${timeoutSeconds} second deadline.`);

    this.name = "RequestTimeoutError";
    this.timeoutSeconds = timeoutSeconds;
  }
}

/**
 * The request never reached an HTTP answer: the connection failed or dropped.
 *
 * Like `RequestTimeoutError` it is not an `ApiError`: there is no status and no
 * problem body, and the request may still have been processed by the backend.
 */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super("The request could not reach the API.", { cause });

    this.name = "NetworkError";
  }
}

/**
 * Whether a thrown value is the abort of a deadline.
 *
 * `AbortSignal.timeout()` rejects the fetch with a `TimeoutError` DOMException
 * named `TimeoutError`, but a proxy or an older runtime can surface a plain
 * `AbortError`, so both names count when the signal itself is aborted.
 */
function isTimeout(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof RequestTimeoutError) {
    return true;
  }

  if (typeof error !== "object" || error === null) {
    return false;
  }

  const name = (error as { name?: unknown }).name;

  return signal.aborted && (name === "TimeoutError" || name === "AbortError");
}

function getApiUrl(): string {
  const value = process.env.NEXT_PUBLIC_API_URL;

  if (value === undefined || value.trim() === "") {
    return DEFAULT_API_URL;
  }

  return value.replace(/\/+$/, "");
}

/**
 * The error of a failed response.
 *
 * The body is optional in practice: a crashed process, a proxy or a dropped
 * connection can answer with no body or with HTML. The HTTP status is then the
 * only trustworthy information, so it is always kept and the body falls back to
 * an empty object instead of throwing a second error while handling the first.
 */
async function readProblem(response: Response): Promise<ApiError> {
  const metadata = readMetadata(response);
  let body: Record<string, unknown> = {};

  try {
    const parsed: unknown = await response.json();

    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // No body, or it was not JSON: keep the status and move on.
  }

  const code =
    typeof body.code === "string" && body.code !== ""
      ? body.code
      : "HTTP_ERROR";
  const title = typeof body.title === "string" ? body.title : null;
  const detail = typeof body.detail === "string" ? body.detail : null;

  // A `5xx` detail may be an internal message about the server itself. It is
  // kept on the error for a developer, but never used as the displayed reason.
  const message =
    response.status >= 500
      ? "The server could not process the request."
      : (detail ?? title ?? "The request could not be processed.");

  return new ApiError(response.status, code, message, body, metadata);
}

function buildQuery(filters: PlaceSearchFilters): string {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") {
      params.set(key, value);
    }
  }

  const query = params.toString();

  return query === "" ? "" : `?${query}`;
}

/** Searches places through the API. */
export async function searchPlaces(
  filters: PlaceSearchFilters,
): Promise<PlaceSearchResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/places${buildQuery(filters)}`,
    { headers: { Accept: "application/json" } },
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlaceSearchResponse;
}

/** Loads a place with its menu items through the API. */
export async function getPlace(placeId: string): Promise<PlaceDetailResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/places/${encodeURIComponent(placeId)}`,
    { headers: { Accept: "application/json" } },
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlaceDetailResponse;
}

/**
 * Loads the districts that the API knows about.
 *
 * The API does not expose a dedicated taxonomy endpoint in this milestone, so
 * the districts are derived from the places that the search returns. The
 * request asks for the maximum page size so that every district of the
 * dataset is represented, not only the districts of the first page.
 */
export async function getDistricts(): Promise<string[]> {
  const response = await searchPlaces({ limit: "200" });

  const districts = new Set(response.items.map((place) => place.district));

  return [...districts].sort((left, right) => left.localeCompare(right, "vi"));
}

/** Formats an amount in VND. */

/* -------------------------------------------------------------------------
 * Authenticated calls
 *
 * Every function below takes the bearer token explicitly. Only server code
 * can read that token, so only server code calls them.
 * ---------------------------------------------------------------------- */

function authorized(token: string, init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
    // The caller's own draft is never cached by Next.js.
    cache: "no-store",
  };
}

export interface LoginResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
}

/** `POST /auth/login`: exchanges credentials for an access token. */
export async function login(
  email: string,
  password: string,
): Promise<LoginResponse> {
  const response = await fetch(`${getApiUrl()}/api/v1/auth/login`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    cache: "no-store",
  });

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as LoginResponse;
}

/**
 * `POST /auth/register`: creates an account and returns its access token.
 *
 * The display name is the only profile field the API stores; the email is
 * never returned.
 */
export async function register(
  email: string,
  password: string,
  displayName: string,
): Promise<LoginResponse> {
  const response = await fetch(`${getApiUrl()}/api/v1/auth/register`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, displayName }),
    cache: "no-store",
  });

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as LoginResponse;
}

/**
 * Creates the `Idempotency-Key` for one new logical planning operation.
 *
 * The value is a UUID v4 (36 printable ASCII characters, within the backend's
 * 1..128 range). The form creates it on submit and passes it through the server
 * action, so every HTTP attempt of that one operation reuses the same key while
 * a new submit gets a distinct key. It is never derived from request content
 * and never names a `logicalRunId`: the server alone binds the key to one
 * logical run and allocates its attempts.
 */
export function newPlanningIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * `POST /planning-runs`: starts one agent run and returns its private draft.
 *
 * The body carries only the user's words and a date. The group is sent as an
 * id the backend re-checks against the caller's membership; it never carries
 * the caller's identity.
 *
 * This is the one call with its own deadline: the backend bounds a run at 90
 * seconds, so the fetch is aborted a few seconds later. The abort is reported
 * as `RequestTimeoutError`, never as an `ApiError`: there is no HTTP answer,
 * and the run may well have completed on the server. The caller must not
 * resubmit it with a different key.
 */
export async function runAgent(
  token: string,
  input: {
    prompt: string;
    date: string;
    groupId?: string;
    hoursFrom: string;
    hoursTo: string;
    startingPoint: string;
  },
  idempotencyKey: string,
): Promise<PlanningRunResult> {
  const timeoutSeconds =
    PLANNING_TIMEOUT_SECONDS + PLANNING_FETCH_GRACE_SECONDS;
  const signal = AbortSignal.timeout(timeoutSeconds * 1000);

  let response: Response;

  try {
    response = await fetch(
      `${getApiUrl()}/api/v1/planning-runs`,
      authorized(token, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(input),
        signal,
      }),
    );
  } catch (error) {
    if (isTimeout(error, signal)) {
      throw new RequestTimeoutError(timeoutSeconds);
    }

    throw new NetworkError(error);
  }

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanningRunResult;
}

/**
 * The states of a candidate shortlist, as the backend stores them.
 */
export type ShortlistStatus =
  | "COLLECTING"
  | "READY"
  | "COLLECTION_FAILED"
  | "CONFIRMED"
  | "SCHEDULE_GENERATING"
  | "SCHEDULE_GENERATED"
  | "SCHEDULE_FAILED";

/**
 * One collected place.
 *
 * `scores` and `reasoning` are keyed by participant alias, never by user id:
 * `me` is the caller, `m1`, `m2`… are the other active members.
 */
export interface ShortlistCandidate {
  readonly candidateId: string;
  readonly placeId: string;
  readonly ordinal: number;
  readonly selection: boolean;
  readonly pinned: boolean;
  readonly scores: Readonly<Record<string, number>>;
  readonly reasoning: Readonly<Record<string, string>>;
}

/** The owner-private shortlist of one planning run. */
export interface ShortlistView {
  readonly runId: string;
  readonly shortlistId: string;
  readonly status: ShortlistStatus;
  readonly version: number;
  readonly etag: string;
  readonly confirmedAt: string | null;
  readonly shortlist: {
    readonly count: number;
    readonly candidates: readonly ShortlistCandidate[];
  };
}

export type ShortlistAction = "remove" | "pin" | "restore";

/**
 * Sends one request that may run the model, bounded like `runAgent`.
 *
 * It never retries: a timeout or a dropped connection says nothing about
 * whether the backend finished, so only the caller can decide what is safe.
 */
async function fetchPlanningStage(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const timeoutSeconds =
    PLANNING_TIMEOUT_SECONDS + PLANNING_FETCH_GRACE_SECONDS;
  const signal = AbortSignal.timeout(timeoutSeconds * 1000);

  let response: Response;

  try {
    response = await fetch(`${getApiUrl()}${path}`, { ...init, signal });
  } catch (error) {
    if (isTimeout(error, signal)) {
      throw new RequestTimeoutError(timeoutSeconds);
    }

    throw new NetworkError(error);
  }

  if (!response.ok) {
    throw await readProblem(response);
  }

  return response;
}

function runPath(runId: string, resource: string): string {
  return `/api/v1/planning-runs/${encodeURIComponent(runId)}/${resource}`;
}

/**
 * `POST /planning-runs/shortlists`: collects and scores the candidates.
 *
 * The contract has no `Idempotency-Key` here: every call starts a new run, so
 * it must never be resent automatically. `amountVnd` is the budget of an
 * individual trip; the backend requires it without a group and rejects it with
 * one.
 */
export async function createShortlist(
  token: string,
  input: {
    readonly prompt: string;
    readonly date: string;
    readonly hoursFrom: string;
    readonly hoursTo: string;
    readonly startingPoint: string;
  } & (
    | { readonly groupId: string; readonly amountVnd?: never }
    | { readonly amountVnd: number; readonly groupId?: never }
  ),
): Promise<ShortlistView> {
  const response = await fetchPlanningStage(
    "/api/v1/planning-runs/shortlists",
    authorized(token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );

  return (await response.json()) as ShortlistView;
}

/** `GET /planning-runs/:runId/shortlist`: owner only, never changes state. */
export async function getShortlist(
  token: string,
  runId: string,
): Promise<ShortlistView> {
  const response = await fetch(
    `${getApiUrl()}${runPath(runId, "shortlist")}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ShortlistView;
}

/** `PATCH /planning-runs/:runId/shortlist`: remove, pin or restore places. */
export async function updateShortlist(
  token: string,
  runId: string,
  etag: string,
  operations: readonly {
    readonly candidateId: string;
    readonly action: ShortlistAction;
  }[],
): Promise<ShortlistView> {
  const response = await fetch(
    `${getApiUrl()}${runPath(runId, "shortlist")}`,
    authorized(token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify({ operations }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ShortlistView;
}

/**
 * `POST /planning-runs/:runId/shortlist/confirm`: Confirmation 1.
 *
 * The backend binds the key to the ETag, so a retry must resend both unchanged.
 */
export async function confirmShortlist(
  token: string,
  runId: string,
  etag: string,
  idempotencyKey: string,
): Promise<ShortlistView> {
  const response = await fetch(
    `${getApiUrl()}${runPath(runId, "shortlist/confirm")}`,
    authorized(token, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
        "If-Match": etag,
      },
      body: "{}",
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ShortlistView;
}

/**
 * `POST /planning-runs/:runId/schedule`: builds the schedule (Stage 2).
 *
 * After a failure only the original key may retry, so the caller must keep it.
 */
export async function generateSchedule(
  token: string,
  runId: string,
  idempotencyKey: string,
): Promise<PlanDraft> {
  const response = await fetchPlanningStage(
    runPath(runId, "schedule"),
    authorized(token, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: "{}",
    }),
  );

  return (await response.json()) as PlanDraft;
}

/** `GET /planning-runs/:runId/schedule`: the plan, or a 404 before it exists. */
export async function getGeneratedSchedule(
  token: string,
  runId: string,
): Promise<PlanDraft> {
  const response = await fetch(
    `${getApiUrl()}${runPath(runId, "schedule")}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanDraft;
}

/**
 * `POST /request-lifecycle/opened`: starts the measurement of one request.
 *
 * Called once when a planning page opens, in both modes. The id it returns is
 * carried through the draft and its edits to Save, where the backend writes the
 * matching `plan.saved` from its own clock. The time of this call is therefore
 * the start of the measured interval, and it is the server's time, not the
 * browser's.
 *
 * A failure returns null instead of throwing: an unmeasured request must still
 * be plannable. Nothing is then recorded for it, and no duration is invented.
 */
export async function openRequest(
  token: string,
  mode: "agent" | "manual",
): Promise<{ requestId: string; mode: string } | null> {
  try {
    const response = await fetch(
      `${getApiUrl()}/api/v1/request-lifecycle/opened`,
      authorized(token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      }),
    );

    if (!response.ok) {
      return null;
    }

    const opened = (await response.json()) as {
      requestId?: unknown;
      mode?: unknown;
    };

    return typeof opened.requestId === "string" &&
      typeof opened.mode === "string"
      ? { requestId: opened.requestId, mode: opened.mode }
      : null;
  } catch {
    return null;
  }
}

/** `POST /plans`: stores the draft the user is about to review. */
export async function createDraft(
  token: string,
  input: {
    schedule: Schedule;
    groupId?: string;
    tripDate?: string;
    hoursFrom?: string;
    hoursTo?: string;
    startingPoint?: string;
    /**
     * The measured request this draft belongs to, from `openRequest`.
     *
     * Both are sent together or not at all: the backend rejects a half pair
     * rather than storing a draft it could not attribute.
     */
    requestId?: string;
    mode?: string;
  },
): Promise<PlanDraft> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans`,
    authorized(token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanDraft;
}

/** `GET /plans/:planId`: the owner's draft with its cost preview. */
export async function getDraft(
  token: string,
  planId: string,
): Promise<PlanDraft> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanDraft;
}

/**
 * `PATCH /plans/:planId`: replaces the schedule with a new revision.
 *
 * `If-Match` carries the ETag the user has actually seen, so an edit can never
 * overwrite a revision they have not reviewed.
 */
export async function updateDraft(
  token: string,
  planId: string,
  etag: string,
  schedule: Schedule,
): Promise<PlanDraft> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}`,
    authorized(token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify({ schedule }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanDraft;
}

/** GET /plans/:planId/editors: the owner's per-plan grants. */
export async function listPlanEditors(
  token: string,
  planId: string,
): Promise<PlanEditorsView> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}/editors`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanEditorsView;
}

/**
 * POST /plans/:planId/editors: grants one active group member draft access.
 *
 * 200 is an idempotent replay of an existing grant; only 201 created one.
 */
export async function grantPlanEditor(
  token: string,
  planId: string,
  userId: string,
): Promise<{ created: boolean }> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}/editors`,
    authorized(token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return { created: response.status === 201 };
}

/** DELETE /plans/:planId/editors/:userId: revokes one grant. */
export async function revokePlanEditor(
  token: string,
  planId: string,
  userId: string,
): Promise<void> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}/editors/${encodeURIComponent(userId)}`,
    authorized(token, { method: "DELETE" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }
}

/** The publication returned by Save. */
export interface SavePublication {
  readonly publicationId: string;
  readonly planRevision: number;
  /** `warnings` is absent from a publication saved before it existed. */
  readonly validator?: {
    readonly warnings?: readonly {
      readonly code: string;
      readonly date: string;
    }[];
  };
}

/**
 * How a successful Save happened.
 *
 * - `created`: `201`, a new publication was created by this request.
 * - `replayed`: `200` with `Idempotency-Replayed: true`, the response of an
 *   earlier request with the same key and fingerprint.
 * - `already-published`: `200` without that header, the revision had already
 *   been published (possibly by a different key), so nothing new was created.
 */
export type SaveOutcome = "created" | "replayed" | "already-published";

export interface SaveDraftResult {
  readonly outcome: SaveOutcome;
  readonly publication: SavePublication;
  readonly metadata: ResponseMetadata;
}

/**
 * `POST /plans/:planId/save`: the user's final confirmation.
 *
 * The three success cases are told apart from the status and the
 * `Idempotency-Replayed` header, never from the body alone: a `200` means the
 * publication already existed, and only the header says whether it was this
 * request's own earlier response. Only `created` proves that this press
 * published something new.
 */
export async function saveDraft(
  token: string,
  planId: string,
  etag: string,
  idempotencyKey: string,
): Promise<SaveDraftResult> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/plans/${encodeURIComponent(planId)}/save`,
    authorized(token, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
        "If-Match": etag,
      },
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  const metadata = readMetadata(response);
  const publication = (await response.json()) as SavePublication;

  return {
    outcome:
      metadata.status === 201
        ? "created"
        : isIdempotencyReplay(metadata)
          ? "replayed"
          : "already-published",
    publication,
    metadata,
  };
}

/** `GET /groups/:groupId/publications`: the schedules the group can see. */
export async function listGroupPublications(
  token: string,
  groupId: string,
): Promise<{
  readonly items: readonly GroupPublication[];
  readonly total: number;
}> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups/${encodeURIComponent(groupId)}/publications`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as {
    readonly items: readonly GroupPublication[];
    readonly total: number;
  };
}

/** `GET /groups/:groupId`: the group and its members. */
export async function getGroup(
  token: string,
  groupId: string,
): Promise<GroupView> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups/${encodeURIComponent(groupId)}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as GroupView;
}

/** One group in the caller's own list, as `GET /groups` returns it. */
export interface GroupListItem {
  readonly id: string;
  readonly name: string;
  readonly totalBudgetVnd: number;
  readonly ownerId: string;
  /** The caller's own user id, from their own member row of this group. */
  readonly userId: string;
  readonly memberRole: string;
  readonly spendingCapVnd: number | null;
  readonly activeMemberCount: number;
}

/** `GET /groups`: every group the caller is an active member of. */
export async function listGroups(
  token: string,
): Promise<readonly GroupListItem[]> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as readonly GroupListItem[];
}

/** `POST /groups`: creates a group; the caller becomes its owner. */
export async function createGroup(
  token: string,
  input: { readonly name: string; readonly totalBudgetVnd: number },
): Promise<GroupView> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups`,
    authorized(token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as GroupView;
}

/**
 * The invite created by `POST /groups/:groupId/invites`.
 *
 * `token` is a secret shown exactly once: it is never stored by the client and
 * never put in a URL the app logs. The page that shows it is the only place it
 * appears.
 */
export interface CreatedInvite {
  readonly inviteId: string;
  readonly token: string;
  readonly expiresAt: string;
}

/** `POST /groups/:groupId/invites`: owner only, no body. */
export async function createInvite(
  token: string,
  groupId: string,
): Promise<CreatedInvite> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups/${encodeURIComponent(groupId)}/invites`,
    authorized(token, { method: "POST" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as CreatedInvite;
}

/** The membership returned when an invite is accepted. */
export interface AcceptedInvite {
  readonly groupId: string;
  readonly member: {
    readonly userId: string;
    readonly displayName: string;
    readonly role: string;
    readonly status: string;
    readonly spendingCapVnd: number | null;
  };
}

/** `POST /invites/:token/accept`: joins the invite's group, or reactivates. */
export async function acceptInvite(
  token: string,
  inviteToken: string,
): Promise<AcceptedInvite> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/invites/${encodeURIComponent(inviteToken)}/accept`,
    authorized(token, { method: "POST" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as AcceptedInvite;
}

/**
 * `PATCH /groups/:groupId/members/:userId/cap`: sets one member's own cap.
 *
 * The API refuses a target other than the caller, owner or not, so the only
 * value the UI ever passes is the caller themself.
 */
export async function setMemberCap(
  token: string,
  groupId: string,
  userId: string,
  spendingCapVnd: number | null,
): Promise<GroupView["members"][number]> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}/cap`,
    authorized(token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spendingCapVnd }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as GroupView["members"][number];
}

export interface GroupView {
  readonly id: string;
  readonly name: string;
  readonly totalBudgetVnd: number;
  readonly ownerId: string;
  readonly members: readonly {
    readonly userId: string;
    readonly displayName: string;
    readonly role: string;
    readonly status: string;
    readonly spendingCapVnd: number | null;
  }[];
}

/* -------------------------------------------------------------------------
 * Observability (read-only, operator only)
 *
 * The backend decides who may read these; this client only carries the
 * token. Nothing here mutates: there is no write call to add.
 * ---------------------------------------------------------------------- */

export interface MetricsSnapshotView {
  readonly schemaVersion: number;
  readonly eventCount: number;
  readonly runCount: number;
  readonly plansPerHour: readonly {
    readonly hourUtc: string;
    readonly plans: number;
  }[];
  readonly planDurationMs: DurationSummary;
  readonly successfulPlanDurationMs: DurationSummary;
  readonly runStatuses: Readonly<Record<string, number>>;
  readonly toolStructure: {
    readonly total: number;
    readonly valid: number;
    readonly invalid: number;
    readonly unknown: number;
    readonly startedWithoutCompletion: number;
    readonly rate: number | null;
    readonly argumentValid: number;
    readonly argumentInvalid: number;
    readonly outputValid: number;
    readonly outputInvalid: number;
    readonly outputUnknown: number;
  };
  readonly repairs: {
    readonly total: number;
    readonly runsWithRepair: number;
    readonly eligibleRuns: number;
    readonly averagePerEligibleRun: number | null;
    readonly exhaustedRuns: number;
  };
  readonly validator: {
    readonly rejectedExecutions: number;
    readonly rejectedRuns: number;
    readonly passedExecutions: number;
    readonly violationInstances: number;
    readonly byCode: Readonly<Record<string, number>>;
  };
  readonly limits: {
    readonly total: number;
    readonly byLimit: Readonly<Record<string, number>>;
  };
  readonly modelCalls: {
    readonly total: number;
    readonly succeeded: number;
    readonly failed: number;
    readonly timedOut: number;
    readonly promptTokens: number | null;
    readonly completionTokens: number | null;
    readonly totalTokens: number | null;
  };
  readonly modelSpend: {
    readonly available: boolean;
    readonly reason: string;
    /** Integer micro-USD of priced calls, or null when none could be priced. */
    readonly costMicros: number | null;
    readonly currency: "USD";
    readonly tableVersion: string;
    readonly pricedCalls: number;
    readonly unpricedCalls: number;
    readonly unknownModels: readonly string[];
    readonly byModel: readonly {
      readonly model: string;
      readonly calls: number;
      readonly promptTokens: number | null;
      readonly completionTokens: number | null;
      readonly costMicros: number | null;
    }[];
  };
  readonly dataQuality: {
    readonly complete: boolean;
    readonly issues: readonly {
      readonly code: string;
      readonly count: number;
    }[];
  };
}

export interface DurationSummary {
  readonly samples: number;
  readonly p50: number | null;
  readonly p90: number | null;
}

export interface SloView {
  readonly sloId: string;
  readonly state: "HEALTHY" | "BREACHED" | "INSUFFICIENT_DATA";
  readonly achievedPercent: number | null;
  readonly targetPercent: number;
  readonly eligible: number;
  readonly good: number;
  readonly slow: number;
  readonly failed: number;
  readonly exclusions: {
    readonly inFlight: number;
    readonly ambiguous: number;
    readonly invalidDuration: number;
  };
  readonly minimumSamples: number;
  readonly thresholdMs: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly reason: string | null;
}

export interface AlertStateView {
  readonly open: AlertRecordView | null;
  readonly lastEvaluatedAt: string | null;
  readonly lastState: string | null;
}

export interface AlertRecordView {
  readonly alertId: string;
  readonly ruleId: string;
  readonly severity: string;
  readonly status: "firing" | "resolved";
  readonly timestamp: string;
  readonly sloId: string;
  readonly measuredPercent: number | null;
  readonly thresholdPercent: number;
  readonly eligible: number;
  readonly good: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly source: "production" | "rehearsal";
  readonly transition: string;
  readonly worstPercent: number | null;
  readonly evaluations: number;
}

/**
 * The spend cap the backend enforces, and what it has used.
 *
 * Every amount is integer micro-USD: `micros / 1_000_000` is the dollar
 * figure, and the raw number is what the arithmetic uses.
 */
export interface SpendView {
  readonly capMicros: number;
  readonly currency: "USD";
  readonly spentMicros: number;
  readonly reservedMicros: number;
  readonly remainingMicros: number;
  readonly utilizationPercent: number;
  readonly unknownCostCalls: number;
  readonly capped: boolean;
  readonly policy: "refuse" | "allow";
  readonly source: string;
  readonly tableVersion: string;
}

export interface ObservabilityMetricsResponse {
  readonly generatedAt: string;
  readonly timezone: "UTC";
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly dataUpdatedAt: string | null;
  readonly metrics: MetricsSnapshotView;
  readonly slo: SloView;
  readonly alert: AlertStateView;
  readonly spend: SpendView;
  readonly source: {
    readonly available: boolean;
    readonly error: { readonly code: string; readonly message: string } | null;
    readonly linesKept: number;
    readonly parseErrors: readonly {
      readonly line: number;
      readonly reason: string;
    }[];
  };
}

export interface RunLookupResponse {
  readonly runId: string;
  readonly timezone: "UTC";
  readonly dataUpdatedAt: string | null;
  readonly events: readonly {
    readonly timestamp: string;
    readonly eventName: string;
    readonly runId?: string;
    readonly durationMs?: number;
    readonly status?: string;
    readonly attributes: Readonly<
      Record<string, string | number | boolean | null>
    >;
  }[];
  readonly total: number;
  readonly truncated: boolean;
  readonly trace: {
    readonly runId: string;
    readonly startedAt: string | null;
    readonly terminatedAt: string | null;
    readonly terminalOutcome: string | null;
    readonly durationMs: number | null;
    readonly steps: readonly {
      readonly index: number;
      readonly kind: string;
      readonly timestamp: string | null;
      readonly eventName: string;
      readonly status: string | null;
      readonly durationMs: number | null;
      readonly name: string | null;
      readonly argumentStructure: string | null;
      readonly outputStructure: string | null;
      readonly repairRound: number | null;
      readonly ruleCodes: string | null;
      readonly violationCount: number | null;
      readonly limit: string | null;
      readonly promptTokens: number | null;
      readonly completionTokens: number | null;
      readonly totalTokens: number | null;
      /** Integer micro-USD, or null when the call could not be priced. */
      readonly costMicros: number | null;
      readonly unmatchedStart: boolean;
    }[];
    readonly usage: {
      readonly promptTokens: number;
      readonly completionTokens: number;
      readonly totalTokens: number;
      readonly costMicros: number;
      readonly pricedModelCalls: number;
      readonly unpricedModelCalls: number;
    };
    readonly limitations: readonly string[];
  };
  readonly source: {
    readonly available: boolean;
    readonly error: { readonly code: string; readonly message: string } | null;
  };
}

export interface AlertHistoryResponse {
  readonly rule: {
    readonly id: string;
    readonly severity: string;
    readonly sloId: string;
    readonly firingState: string;
  };
  readonly current: AlertStateView;
  readonly entries: readonly AlertRecordView[];
  readonly total: number;
  readonly truncated: boolean;
}

/** `GET /observability/metrics`: the Phase 2.2 aggregation, as the API built it. */
export async function getObservabilityMetrics(
  token: string,
  range: { readonly from?: string; readonly to?: string } = {},
): Promise<ObservabilityMetricsResponse> {
  const params = new URLSearchParams();

  if (range.from !== undefined) params.set("from", range.from);
  if (range.to !== undefined) params.set("to", range.to);

  const query = params.toString();
  const response = await fetch(
    `${getApiUrl()}/api/v1/observability/metrics${query === "" ? "" : `?${query}`}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ObservabilityMetricsResponse;
}

/** `GET /observability/runs/:runId`: every event of one run, and its trace. */
export async function getObservabilityRun(
  token: string,
  runId: string,
): Promise<RunLookupResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/observability/runs/${encodeURIComponent(runId)}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as RunLookupResponse;
}

/** `GET /observability/alerts`: the alert history. */
export async function getObservabilityAlerts(
  token: string,
): Promise<AlertHistoryResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/observability/alerts`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as AlertHistoryResponse;
}

/** The member's own interest profile (`GET /me/profile`). */
export interface ProfileView {
  readonly interests: readonly string[];
}

/**
 * `GET /me/profile`: the signed-in member's own profile.
 *
 * There is no user id parameter anywhere: the API takes the caller from the
 * verified token, so the UI cannot ask for someone else's profile.
 */
export async function getProfile(token: string): Promise<ProfileView> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/profile`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ProfileView;
}

/** `PATCH /me/profile`: replaces the whole interest list. */
export async function updateProfile(
  token: string,
  interests: readonly string[],
): Promise<ProfileView> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/profile`,
    authorized(token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ interests }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ProfileView;
}

/** One entry of the member's want-to-go list. */
export interface SavedPlaceView {
  readonly placeId: string;
  readonly savedAt: string;
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
}

/** The member's want-to-go list (`GET /me/places`). */
export interface SavedPlaceListResponse {
  readonly items: readonly SavedPlaceView[];
  readonly total: number;
}

/**
 * `GET /me/places`: the signed-in member's own want-to-go list.
 *
 * Like the profile, there is no user id parameter: the API takes the caller
 * from the verified token, so the UI cannot ask for another member's list.
 */
export async function getSavedPlaces(
  token: string,
): Promise<SavedPlaceListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/places`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as SavedPlaceListResponse;
}

/** `PUT /me/places/:placeId`: saves a place, idempotently. */
export async function savePlace(
  token: string,
  placeId: string,
): Promise<SavedPlaceListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/places/${encodeURIComponent(placeId)}`,
    authorized(token, { method: "PUT" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as SavedPlaceListResponse;
}

/** `DELETE /me/places/:placeId`: removes a place from the list. */
export async function removeSavedPlace(
  token: string,
  placeId: string,
): Promise<SavedPlaceListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/places/${encodeURIComponent(placeId)}`,
    authorized(token, { method: "DELETE" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as SavedPlaceListResponse;
}

/**
 * The four problem categories of the brief (scope part 8).
 *
 * They are the whole vocabulary the API accepts: closed, wrong price, too far,
 * and not a good fit. The vocabulary lives in `lib/problem-report-form.ts` so
 * the pure checks can be tested without Next, and is re-exported here so pages
 * keep importing from one place.
 */
export {
  PROBLEM_CATEGORIES as PROBLEM_CATEGORY_OPTIONS,
  problemCategoryLabel,
} from "./problem-report-form";
import type { ProblemCategory } from "./problem-report-form";

export type { ProblemCategory };

/** One stored report (`GET /problem-reports`). */
export interface ProblemReportView {
  readonly id: string;
  readonly placeId: string;
  readonly placeName: string;
  readonly category: ProblemCategory;
  readonly detail: string;
  /** The agent run it came from, or null when there was none. */
  readonly runId: string | null;
  readonly createdAt: string;
}

/** The member's own reports (`GET /problem-reports`). */
export interface ProblemReportListResponse {
  readonly items: readonly ProblemReportView[];
  readonly total: number;
}

/**
 * `GET /problem-reports`: the signed-in member's own reports.
 *
 * There is no user id parameter: the API takes the caller from the verified
 * token, so the UI cannot ask for another member's reports. The optional
 * filters narrow within that member's own list.
 */
export async function getProblemReports(
  token: string,
  filter: { category?: string; runId?: string } = {},
): Promise<ProblemReportListResponse> {
  const query = new URLSearchParams();

  if (filter.category !== undefined && filter.category !== "") {
    query.set("category", filter.category);
  }

  if (filter.runId !== undefined && filter.runId !== "") {
    query.set("runId", filter.runId);
  }

  const suffix = query.toString() === "" ? "" : `?${query.toString()}`;
  const response = await fetch(
    `${getApiUrl()}/api/v1/problem-reports${suffix}`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ProblemReportListResponse;
}

/**
 * `POST /problem-reports`: reports a problem on a place.
 *
 * The body carries no member id: the reporter comes from the token. `runId` is
 * sent only when the report is made from a real agent run, so a report made
 * from the place page is honestly uncorrelated rather than given a made-up id.
 *
 * A repeat of the same report answers `200` with the existing row instead of
 * creating a second one, which `created` reports to the caller.
 */
export async function submitProblemReport(
  token: string,
  input: {
    placeId: string;
    category: ProblemCategory;
    detail: string;
    runId?: string;
  },
): Promise<{ report: ProblemReportView; created: boolean }> {
  const response = await fetch(`${getApiUrl()}/api/v1/problem-reports`, {
    ...authorized(token, { method: "POST" }),
    headers: {
      ...authorized(token).headers,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      placeId: input.placeId,
      category: input.category,
      detail: input.detail,
      ...(input.runId === undefined || input.runId === ""
        ? {}
        : { runId: input.runId }),
    }),
  });

  if (!response.ok) {
    throw await readProblem(response);
  }

  return {
    report: (await response.json()) as ProblemReportView,
    created: response.status === 201,
  };
}

/** One step of the reporter-safe run log. */
export interface ReporterRunLogStep {
  readonly index: number;
  readonly kind: string;
  readonly timestamp: string | null;
  readonly eventName: string;
  readonly status: string | null;
  readonly durationMs: number | null;
  readonly name: string | null;
  readonly ruleCodes: string | null;
  readonly violationCount: number | null;
  readonly limit: string | null;
  readonly unmatchedStart: boolean;
}

/** The narrow log of one run, as its reporter may read it. */
export interface ReporterRunLogResponse {
  readonly reportId: string;
  readonly runId: string;
  readonly timezone: "UTC";
  readonly sourceAvailable: boolean;
  readonly dataUpdatedAt: string | null;
  readonly startedAt: string | null;
  readonly terminatedAt: string | null;
  readonly terminalOutcome: string | null;
  readonly durationMs: number | null;
  readonly steps: readonly ReporterRunLogStep[];
  readonly total: number;
  readonly truncated: boolean;
  readonly limitations: readonly string[];
}

/**
 * `GET /problem-reports/:reportId/run-log`: the safe log of the run a report
 * points at.
 *
 * It is a separate call from the report list on purpose: the list stays cheap,
 * and the log is read only when the reporter asks for it. The API decides who
 * may read it from the token, so there is no member id here.
 */
export async function getProblemReportRunLog(
  token: string,
  reportId: string,
): Promise<ReporterRunLogResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/problem-reports/${encodeURIComponent(reportId)}/run-log`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ReporterRunLogResponse;
}

/** One visit of the member (`GET /me/check-ins`). */
export interface CheckInView {
  readonly placeId: string;
  readonly checkedInAt: string;
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
  readonly lat: number | null;
  readonly lon: number | null;
}

/** The member's visits (`GET /me/check-ins`). */
export interface CheckInListResponse {
  readonly items: readonly CheckInView[];
  readonly total: number;
}

/** One pin of the visit map (`GET /me/check-ins/map`). */
export interface VisitMapPointView {
  readonly placeId: string;
  readonly name: string;
  readonly district: string;
  readonly lat: number;
  readonly lon: number;
}

/** The visit map: drawable points and the visits that could not be placed. */
export interface VisitMapResponse {
  readonly points: readonly VisitMapPointView[];
  readonly withoutCoordinates: readonly {
    readonly placeId: string;
    readonly name: string;
  }[];
  readonly total: number;
}

/** A member's own review of a place. */
export interface PlaceReviewView {
  readonly placeId: string;
  readonly rating: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A review with the place fields a list needs. */
export interface PlaceReviewSummaryView extends PlaceReviewView {
  readonly name: string;
  readonly categoryVi: string;
  readonly district: string;
}

/** The member's own reviews (`GET /me/reviews`). */
export interface PlaceReviewListResponse {
  readonly items: readonly PlaceReviewSummaryView[];
  readonly total: number;
}

/** What the place page needs: may I review, and the review I wrote. */
export interface ReviewEligibilityResponse {
  readonly checkedIn: boolean;
  readonly checkedInAt: string | null;
  readonly canReview: boolean;
  readonly review: PlaceReviewView | null;
}

/**
 * `GET /me/check-ins`: the signed-in member's own visits.
 *
 * No user id parameter: the API takes the caller from the verified token, so
 * the UI cannot ask for another member's visits.
 */
export async function getCheckIns(token: string): Promise<CheckInListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/check-ins`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as CheckInListResponse;
}

/** `GET /me/check-ins/map`: the visits the map can draw. */
export async function getVisitMap(token: string): Promise<VisitMapResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/check-ins/map`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as VisitMapResponse;
}

/** `PUT /me/check-ins/:placeId`: records a visit, idempotently. */
export async function checkIn(
  token: string,
  placeId: string,
): Promise<CheckInListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/check-ins/${encodeURIComponent(placeId)}`,
    authorized(token, { method: "PUT" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as CheckInListResponse;
}

/** `DELETE /me/check-ins/:placeId`: removes a visit. */
export async function removeCheckIn(
  token: string,
  placeId: string,
): Promise<CheckInListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/check-ins/${encodeURIComponent(placeId)}`,
    authorized(token, { method: "DELETE" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as CheckInListResponse;
}

/** `GET /places/:placeId/review-eligibility`: may I review, and my review. */
export async function getReviewEligibility(
  token: string,
  placeId: string,
): Promise<ReviewEligibilityResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/places/${encodeURIComponent(placeId)}/review-eligibility`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ReviewEligibilityResponse;
}

/**
 * `PUT /me/reviews/:placeId`: writes the member's review.
 *
 * Only the rating is sent. The server reads the member from the token and the
 * check-in from the database, so nothing here can assert eligibility.
 */
export async function submitReview(
  token: string,
  placeId: string,
  rating: number,
): Promise<ReviewEligibilityResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/reviews/${encodeURIComponent(placeId)}`,
    authorized(token, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating }),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ReviewEligibilityResponse;
}

/** `DELETE /me/reviews/:placeId`: removes the member's own review. */
export async function removeReview(
  token: string,
  placeId: string,
): Promise<ReviewEligibilityResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/reviews/${encodeURIComponent(placeId)}`,
    authorized(token, { method: "DELETE" }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as ReviewEligibilityResponse;
}

/** `GET /me/reviews`: the member's own reviews. */
export async function getReviews(
  token: string,
): Promise<PlaceReviewListResponse> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/me/reviews`,
    authorized(token),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlaceReviewListResponse;
}
