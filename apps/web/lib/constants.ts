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

/**
 * The UTC offset of every datetime the API reads and writes.
 *
 * Opening hours and schedule times are Vietnam local time, and the schedule
 * contract requires an ISO 8601 datetime with an explicit offset, so the same
 * value is used when a `HH:MM` from a form is turned back into a timestamp.
 * Vietnam has no daylight saving time, so a fixed offset is exact.
 */
export const VIETNAM_UTC_OFFSET = "+07:00";

/**
 * The wall-clock deadline of one planning run, in seconds.
 *
 * It mirrors `AGENT_LIMITS.timeoutMs` of the backend agent loop (90 s), which
 * is the 90-second limit the planning contract promises. The frontend copies
 * it only to describe the wait and to derive the fetch deadline; the backend
 * stays the one that enforces the limit.
 */
export const PLANNING_TIMEOUT_SECONDS = 90;

/**
 * Grace added to the backend deadline before the browser aborts the fetch.
 *
 * The backend may spend its last moments serialising a valid response, so
 * aborting at exactly 90 s would cut off answers the backend considers on
 * time. Five seconds is a small margin, not a second attempt: on timeout the
 * frontend stops and tells the user, because the run may already be done.
 */
export const PLANNING_FETCH_GRACE_SECONDS = 5;
