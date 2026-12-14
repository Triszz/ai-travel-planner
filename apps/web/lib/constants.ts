/**
 * The vocabularies the web app displays.
 *
 * They mirror the allow-lists the API validates against (place categories,
 * districts, weekdays, price levels). The API does not expose a taxonomy
 * endpoint yet, so they are kept here once instead of being copied into each
 * page. `lib/api.ts` re-exports them for the pages that already import them
 * from there.
 */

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

/**
 * The largest page the place search accepts.
 *
 * The contract caps `limit` at 200 and the service enforces `MAX_LIMIT = 200`,
 * so this is the documented maximum, not a guess.
 */
export const PLACES_MAX_LIMIT = 200;
