/**
 * The client of the AI Travel Planner API.
 *
 * The base URL comes from `NEXT_PUBLIC_API_URL` and is a public value: it
 * never contains a credential. The database connection string stays on the
 * server and is never exposed to the browser.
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

/** The error thrown when the API answers with a problem details response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, detail: string) {
    super(detail);

    this.name = "ApiError";
    this.status = status;
    this.code = code;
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
    };

    return new ApiError(
      response.status,
      body.code ?? "HTTP_ERROR",
      body.detail ?? body.title ?? "The request could not be processed.",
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
