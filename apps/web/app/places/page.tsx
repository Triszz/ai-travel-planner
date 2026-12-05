import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import {
  PLACE_CATEGORIES,
  PRICE_LEVELS,
  WEEKDAYS,
  getDistricts,
  searchPlaces,
} from "../../lib/api";
import type { PlaceSearchFilters } from "../../lib/api";
import { Attribution } from "../../components/attribution";
import { PlaceCard } from "../../components/place-card";

export const metadata: Metadata = {
  title: "Tìm địa điểm — AI Travel Planner",
  description: "Tìm địa điểm ở TP.HCM theo loại, quận, giờ mở cửa và mức giá.",
};

/**
 * The place search page.
 *
 * The filters are ordinary query parameters, so the page is a server
 * component that reads them from the URL. The data always comes from the
 * backend API; the frontend never reads the dataset itself.
 *
 * The query parameters and the API calls sit behind a `<Suspense>` boundary
 * so that the shell can be prerendered and the results stream in.
 */
export default function PlacesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Tìm địa điểm ở TP.HCM</h1>
          <p className="mt-1 text-sm text-zinc-600">
            Dữ liệu địa điểm và giờ mở cửa theo giờ Việt Nam (UTC+7).
          </p>
        </div>
        <Link href="/" className="text-sm underline">
          Về trang chủ
        </Link>
      </header>

      <Suspense fallback={<SearchSkeleton />}>
        <SearchPanel searchParams={searchParams} />
      </Suspense>

      <Attribution />
    </main>
  );
}

/** The placeholder that is shown while the results are loading. */
function SearchSkeleton() {
  return (
    <div aria-busy="true">
      <p className="text-sm text-zinc-600">Đang tải danh sách địa điểm…</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="h-32 rounded-lg border border-zinc-200 bg-zinc-50"
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The filter form and the results.
 *
 * This component reads the query parameters and calls the API, so it is
 * rendered on the server for every request.
 */
async function SearchPanel({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;

  const readParam = (name: string): string => {
    const value = params[name];

    if (typeof value === "string") {
      return value;
    }

    if (Array.isArray(value) && typeof value[0] === "string") {
      return value[0];
    }

    return "";
  };

  const filters: PlaceSearchFilters = {
    category: readParam("category"),
    district: readParam("district"),
    weekday: readParam("weekday"),
    time: readParam("time"),
    priceLevel: readParam("priceLevel"),
  };

  const hasOpeningFilter = filters.weekday !== "" && filters.time !== "";

  let results: Awaited<ReturnType<typeof searchPlaces>> | null = null;
  let errorMessage: string | null = null;
  let districts: string[] = [];

  try {
    const [searchResult, knownDistricts] = await Promise.all([
      searchPlaces({ ...filters, limit: "150" }),
      getDistricts(),
    ]);

    results = searchResult;
    districts = knownDistricts;
  } catch (error) {
    errorMessage =
      error instanceof Error
        ? error.message
        : "Không tải được danh sách địa điểm.";
  }

  return (
    <>
      <form
        method="get"
        action="/places"
        className="mb-6 grid gap-3 rounded-lg border border-zinc-200 p-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Loại địa điểm</span>
          <select
            name="category"
            defaultValue={filters.category ?? ""}
            className="rounded border border-zinc-300 px-2 py-1.5"
          >
            <option value="">Tất cả</option>
            {PLACE_CATEGORIES.map((category) => (
              <option key={category.value} value={category.value}>
                {category.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Quận</span>
          <select
            name="district"
            defaultValue={filters.district ?? ""}
            className="rounded border border-zinc-300 px-2 py-1.5"
          >
            <option value="">Tất cả</option>
            {districts.map((district) => (
              <option key={district} value={district}>
                {district}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Thứ trong tuần</span>
          <select
            name="weekday"
            defaultValue={filters.weekday ?? ""}
            className="rounded border border-zinc-300 px-2 py-1.5"
          >
            <option value="">Không chọn</option>
            {WEEKDAYS.map((weekday) => (
              <option key={weekday.value} value={weekday.value}>
                {weekday.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Giờ (giờ Việt Nam)</span>
          <input
            type="time"
            name="time"
            defaultValue={filters.time ?? ""}
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Mức giá</span>
          <select
            name="priceLevel"
            defaultValue={filters.priceLevel ?? ""}
            className="rounded border border-zinc-300 px-2 py-1.5"
          >
            <option value="">Tất cả</option>
            {PRICE_LEVELS.map((level) => (
              <option key={level.value} value={level.value}>
                {level.label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white"
          >
            Tìm
          </button>
          <Link
            href="/places"
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm"
          >
            Xoá bộ lọc
          </Link>
        </div>
      </form>

      {errorMessage !== null && (
        <p
          role="alert"
          className="mb-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          Không tải được danh sách địa điểm: {errorMessage}
        </p>
      )}

      {results !== null && (
        <section aria-label="Kết quả tìm kiếm">
          <p className="mb-3 text-sm text-zinc-600">
            {results.total} địa điểm
            {hasOpeningFilter &&
              ` đang mở cửa ${filters.weekday} lúc ${filters.time}`}
            .
          </p>

          {results.items.length === 0 ? (
            <p className="rounded border border-zinc-200 p-6 text-center text-sm text-zinc-600">
              Không có địa điểm nào khớp với bộ lọc. Hãy bỏ bớt điều kiện.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {results.items.map((place) => (
                <li key={place.id}>
                  <PlaceCard
                    place={place}
                    showOpeningStatus={hasOpeningFilter}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
