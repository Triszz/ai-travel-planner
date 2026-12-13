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

const DEFAULT_API_URL = "http://127.0.0.1:3001";

export const PLACE_CATEGORIES = [
  { value: "art_culture", label: "Nghệ thuật & workshop" },
  { value: "cafe", label: "Cà phê & trà" },
  { value: "entertainment", label: "Vui chơi giải trí" },
  { value: "landmark", label: "Địa danh & công trình" },
  { value: "market", label: "Chợ" },
  { value: "museum", label: "Bảo tàng" },
  { value: "nightlife", label: "Bar & về đêm" },
  { value: "park_nature", label: "Công viên & thiên nhiên" },
  { value: "religious_site", label: "Chùa, nhà thờ, đền" },
  { value: "restaurant", label: "Nhà hàng" },
  { value: "shopping_mall", label: "Trung tâm thương mại" },
  { value: "street_food", label: "Ăn vặt & quán bình dân" },
] as const;

export const WEEKDAYS = [
  { value: "mon", label: "Thứ Hai" },
  { value: "tue", label: "Thứ Ba" },
  { value: "wed", label: "Thứ Tư" },
  { value: "thu", label: "Thứ Năm" },
  { value: "fri", label: "Thứ Sáu" },
  { value: "sat", label: "Thứ Bảy" },
  { value: "sun", label: "Chủ Nhật" },
] as const;

export const PRICE_LEVELS = [
  { value: "1", label: "1 — dưới 50k" },
  { value: "2", label: "2 — 50k–150k" },
  { value: "3", label: "3 — 150k–400k" },
  { value: "4", label: "4 — trên 400k" },
] as const;

/** The menu item kinds returned by the API. */
export type MenuItemKind = "ticket" | "food" | "drink" | "service";

/** The opening status of a place at the requested weekday and time. */
export interface OpeningStatus {
  readonly open: boolean;
  readonly weekday: string;
  readonly time: string;
  readonly closesAtMinute: number | null;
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
  readonly status: string;
  readonly revision: number;
  readonly etag: string;
  readonly schedule: Schedule;
  readonly cost: CostPreview;
}

/** One saved schedule of a group. */
export interface GroupPublication {
  readonly publicationId: string;
  readonly planId: string;
  readonly groupId: string;
  readonly planRevision: number;
  readonly publishedAt: string;
  readonly schedule: Schedule | null;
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

/** The error thrown when the API answers with a problem details response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    detail: string,
    body: Record<string, unknown> = {},
  ) {
    super(detail);

    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function getApiUrl(): string {
  const value = process.env.NEXT_PUBLIC_API_URL;

  if (value === undefined || value.trim() === "") {
    return DEFAULT_API_URL;
  }

  return value.replace(/\/+$/, "");
}

async function readProblem(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as {
      code?: string;
      detail?: string;
      title?: string;
    } & Record<string, unknown>;

    return new ApiError(
      response.status,
      body.code ?? "HTTP_ERROR",
      body.detail ?? body.title ?? "The request could not be processed.",
      body,
    );
  } catch {
    return new ApiError(
      response.status,
      "HTTP_ERROR",
      "The request could not be processed.",
    );
  }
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
export function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat("vi-VN").format(amount)}đ`;
}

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
 * `POST /planning-runs`: starts one agent run and returns its private draft.
 *
 * The body carries only the user's words and a date. The group is sent as an
 * id the backend re-checks against the caller's membership; it never carries
 * the caller's identity.
 */
export async function runAgent(
  token: string,
  input: { prompt: string; date: string; groupId?: string },
): Promise<PlanningRunResult> {
  const response = await fetch(
    `${getApiUrl()}/api/v1/planning-runs`,
    authorized(token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );

  if (!response.ok) {
    throw await readProblem(response);
  }

  return (await response.json()) as PlanningRunResult;
}

/** `POST /plans`: stores the draft the user is about to review. */
export async function createDraft(
  token: string,
  input: { schedule: Schedule; groupId?: string },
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

/** `POST /plans/:planId/save`: the user's final confirmation. */
export async function saveDraft(
  token: string,
  planId: string,
  etag: string,
  idempotencyKey: string,
): Promise<{ readonly publicationId: string; readonly planRevision: number }> {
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

  return (await response.json()) as {
    readonly publicationId: string;
    readonly planRevision: number;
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
