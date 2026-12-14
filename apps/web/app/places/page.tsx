import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { getDistricts, searchPlaces } from "../../lib/api";
import type { PlaceSearchFilters } from "../../lib/api";
import {
  PLACE_CATEGORIES,
  PLACES_MAX_LIMIT,
  PRICE_LEVELS,
  WEEKDAYS,
} from "../../lib/constants";
import { messageForProblem } from "../../lib/problems";
import { ApiError } from "../../lib/api";
import { Attribution } from "../../components/attribution";
import { PlaceCard } from "../../components/place-card";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input, Select } from "../../components/ui/input";
import { Skeleton } from "../../components/ui/skeleton";
import { EmptyState } from "../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Tìm địa điểm",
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
    <div className="mx-auto w-full max-w-6xl px-4">
      <header className="border-b border-border/70 py-10">
        <p className="eyebrow">Danh mục địa điểm</p>
        <h1 className="display-title mt-3 text-3xl sm:text-4xl">
          Tìm địa điểm ở TP.HCM
        </h1>
        <p className="mt-2 max-w-prose text-sm text-muted-foreground">
          Dữ liệu địa điểm và giờ mở cửa theo giờ Việt Nam (UTC+7).
        </p>
      </header>

      <div className="py-8">
        <Suspense fallback={<SearchSkeleton />}>
          <SearchPanel searchParams={searchParams} />
        </Suspense>
      </div>

      <Attribution />
    </div>
  );
}

/** The placeholder that is shown while the results are loading. */
function SearchSkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Đang tải danh sách địa điểm…</span>
      <Skeleton className="h-32" />
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} className="h-72" />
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

  // The caption is prose, so it shows the Vietnamese label. An unknown value
  // falls back to the raw parameter instead of an empty string.
  const weekdayLabel =
    WEEKDAYS.find((weekday) => weekday.value === filters.weekday)?.label ??
    filters.weekday;

  let results: Awaited<ReturnType<typeof searchPlaces>> | null = null;
  let errorMessage: string | null = null;
  let districts: string[] = [];

  try {
    // Two requests: the filtered search for the results, and the unfiltered
    // one that `getDistricts` uses to enumerate every district. The district
    // list must not shrink when a filter is applied, so it cannot be derived
    // from the filtered result. Merging them is a Giai đoạn 2 concern.
    [results, districts] = await Promise.all([
      searchPlaces({ ...filters, limit: String(PLACES_MAX_LIMIT) }),
      getDistricts(),
    ]);
  } catch (error) {
    errorMessage =
      error instanceof ApiError
        ? messageForProblem(error)
        : "Không tải được danh sách địa điểm.";
  }

  return (
    <>
      {/*
        The search bar: one panel, fields on a grid, and the actions on their
        own row at the bottom, so it reads as a place to search rather than as
        a settings form.
      */}
      <form
        method="get"
        action="/places"
        className="rounded-lg border border-border bg-surface p-5 shadow-soft sm:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold">
            Tìm theo tiêu chí
          </h2>
          <Link
            href="/places"
            className="text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            Đặt lại
          </Link>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Loại địa điểm">
            <Select name="category" defaultValue={filters.category ?? ""}>
              <option value="">Tất cả</option>
              {PLACE_CATEGORIES.map((category) => (
                <option key={category.value} value={category.value}>
                  {category.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Quận">
            <Select name="district" defaultValue={filters.district ?? ""}>
              <option value="">Tất cả</option>
              {districts.map((district) => (
                <option key={district} value={district}>
                  {district}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Mức giá">
            <Select name="priceLevel" defaultValue={filters.priceLevel ?? ""}>
              <option value="">Tất cả</option>
              {PRICE_LEVELS.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Thứ trong tuần">
            <Select name="weekday" defaultValue={filters.weekday ?? ""}>
              <option value="">Không chọn</option>
              {WEEKDAYS.map((weekday) => (
                <option key={weekday.value} value={weekday.value}>
                  {weekday.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Giờ (giờ Việt Nam)">
            <Input type="time" name="time" defaultValue={filters.time ?? ""} />
          </Field>

          <div className="flex items-end">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Chọn cả thứ và giờ để lọc theo giờ mở cửa.
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-border/70 pt-5">
          <Button type="submit">Tìm địa điểm</Button>
          <Link
            href="/places"
            className="text-sm text-muted-foreground hover:text-foreground hover:underline"
          >
            Xoá bộ lọc
          </Link>
        </div>
      </form>

      {errorMessage !== null && (
        <Alert tone="error" className="mt-6">
          {errorMessage}
        </Alert>
      )}

      {results !== null && (
        <section aria-label="Kết quả tìm kiếm" className="mt-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 pb-3">
            <h2 className="font-display text-xl font-semibold">
              {results.total} địa điểm
            </h2>
            {hasOpeningFilter && (
              <p className="text-sm text-muted-foreground">
                Đang mở cửa {weekdayLabel} lúc {filters.time}
              </p>
            )}
          </div>

          {results.items.length === 0 ? (
            <div className="mt-6">
              <EmptyState
                title="Không có địa điểm nào khớp"
                description="Hãy bỏ bớt điều kiện lọc, hoặc thử một quận khác."
                headingLevel={2}
                action={
                  <Link
                    href="/places"
                    className="text-sm font-medium text-primary underline"
                  >
                    Xoá bộ lọc
                  </Link>
                }
              />
            </div>
          ) : (
            <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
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
