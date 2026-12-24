import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  ApiError,
  getPlace,
  getReviewEligibility,
  getSavedPlaces,
} from "../../../lib/api";
import { formatVnd } from "../../../lib/format";
import { messageForProblem } from "../../../lib/problems";
import { WEEKDAYS } from "../../../lib/constants";
import { Attribution } from "../../../components/attribution";
import { toPlacePhotoViews } from "../../../lib/place-photos";
import { PlaceDetailMap } from "../../../components/places/place-detail-map";
import { PlacePhotoGallery } from "../../../components/places/place-photo-gallery";
import { Badge } from "../../../components/ui/badge";
import { ErrorState } from "../../../components/ui/error-state";
import { SubmitButton } from "../../../components/ui/submit-button";
import { getAccessToken } from "../../../lib/session";
import { ProblemReportForm } from "../../../components/problem-reports/problem-report-form";
import { submitProblemReportAction } from "../../problem-reports/actions";
import { toggleSavedPlaceAction } from "../actions";
import { toggleCheckInAction, submitReviewAction } from "../visits/actions";
import {
  ReviewForm,
  RemoveReviewForm,
} from "../../../components/places/review-form";

export const metadata: Metadata = {
  title: "Chi tiết địa điểm",
};

/**
 * The route is allowed to block.
 *
 * `instant = false` only opts the segment out of instant-navigation
 * validation: it says a navigation into this page may wait for data. It does
 * **not** control the HTTP status. With Cache Components the prerendered shell
 * is sent first and fixes the status at `200`, and a request-time `notFound()`
 * inside the page runs after that, so it cannot change the status any more.
 *
 * The real `404` for an unknown place therefore comes from `proxy.ts`, which
 * checks the id before rendering. The `notFound()` below still renders the
 * not-found UI for the same case.
 */
export const instant = false;

/**
 * The place detail page.
 *
 * The place and its menu items are returned in a single API response, so the
 * page needs exactly one request.
 *
 * Only a real `404` becomes `notFound()`. Any other failure (a `500`, a
 * network error) is shown as an error page instead: turning it into "this
 * place does not exist" would hide a broken backend as missing data.
 *
 * Layout: the hero and the identity of the place span the page, then the
 * description sits beside a sticky facts column on desktop and stacks under it
 * on mobile. Opening hours and the menu come last, because they are reference
 * material rather than the reason someone opened the page.
 */
export default async function PlaceDetailPage({
  params,
}: {
  params: Promise<{ placeId: string }>;
}) {
  const { placeId } = await params;

  let detail: Awaited<ReturnType<typeof getPlace>>;

  try {
    detail = await getPlace(placeId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }

    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8">
        <ErrorState
          description={
            error instanceof ApiError
              ? messageForProblem(error)
              : "Không kết nối được tới máy chủ."
          }
          homeHref="/places"
        />
      </div>
    );
  }

  const { place, menuItems, openingHours } = detail;

  // The want-to-go state is per member, so it needs the session. The page
  // itself stays public: a visitor who is not signed in simply sees the
  // button, and the action sends them to sign in first. A failure here must
  // not hide the place, so it degrades to "not saved".
  const token = await getAccessToken();
  const saved =
    token === null
      ? false
      : await getSavedPlaces(token)
          .then((list) =>
            list.items.some((entry) => entry.placeId === place.id),
          )
          .catch(() => false);

  // The visit and review state are per member too. A failure degrades to
  // "not checked in", so it can never hide the place or claim a review right
  // the member does not have: the API decides again on any write.
  const eligibility =
    token === null
      ? null
      : await getReviewEligibility(token, place.id).catch(() => null);
  const checkedIn = eligibility?.checkedIn ?? false;
  const myReview = eligibility?.review ?? null;

  const weekdayLabels = new Map<string, string>(
    WEEKDAYS.map((weekday) => [weekday.value, weekday.label]),
  );

  const openDays = openingHours?.filter((day) => day.periods.length > 0).length;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      {/* 1. Back navigation */}
      <nav aria-label="Đường dẫn" className="text-sm">
        <ol className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <li>
            <Link href="/" className="hover:text-foreground hover:underline">
              Trang chủ
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link
              href="/places"
              className="hover:text-foreground hover:underline"
            >
              Địa điểm
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="min-w-0 truncate text-foreground">
            {place.name}
          </li>
        </ol>
      </nav>

      {/* 2. Real photos, or an explicit empty state. */}
      <PlacePhotoGallery
        photos={toPlacePhotoViews(place.photos ?? [])}
        placeName={place.name}
      />

      {/* 3. Identity */}
      <header className="mt-6 border-b border-border/70 pb-6">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="font-medium text-primary">{place.categoryVi}</span>
          <span aria-hidden="true">·</span>
          <span>{place.district}</span>
          <Badge tone="neutral" className="ml-auto">
            {place.indoorOutdoor === "indoor" ? "Trong nhà" : "Ngoài trời"}
          </Badge>
        </div>

        <h1 className="display-title mt-2 text-3xl sm:text-4xl">
          {place.name}
        </h1>
        {place.nameEn !== null && (
          <p className="mt-1 text-base text-muted-foreground italic">
            {place.nameEn}
          </p>
        )}

        {/* Want-to-go: one place, one entry, toggled in place. */}
        <form action={toggleSavedPlaceAction} className="mt-4">
          <input type="hidden" name="placeId" value={place.id} />
          <input
            type="hidden"
            name="intent"
            value={saved ? "remove" : "save"}
          />
          <SubmitButton
            variant={saved ? "secondary" : "primary"}
            pendingLabel={saved ? "Đang bỏ..." : "Đang lưu..."}
          >
            {saved ? "Đã lưu · Bỏ khỏi danh sách" : "Muốn ghé"}
          </SubmitButton>
          <Link
            href="/places/mine"
            className="ml-3 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Địa điểm của tôi
          </Link>
        </form>

        {/*
          Check-in: the other fact about a place, deliberately a separate
          control from "Muốn ghé". One is an intention, this one is a visit,
          and a member can have either, both, or neither.
        */}
        <form action={toggleCheckInAction} className="mt-3">
          <input type="hidden" name="placeId" value={place.id} />
          <input
            type="hidden"
            name="intent"
            value={checkedIn ? "remove" : "check-in"}
          />
          <SubmitButton
            variant={checkedIn ? "secondary" : "primary"}
            pendingLabel={checkedIn ? "Đang bỏ..." : "Đang check-in..."}
          >
            {checkedIn ? "Đã đến · Bỏ check-in" : "Check-in"}
          </SubmitButton>
          <Link
            href="/places/visits"
            className="ml-3 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Nơi đã đến
          </Link>
          {checkedIn && eligibility?.checkedInAt != null && (
            <span className="ml-3 text-xs text-muted-foreground tabular-nums">
              {new Date(eligibility.checkedInAt).toLocaleString("vi-VN", {
                timeZone: "Asia/Ho_Chi_Minh",
              })}
            </span>
          )}
        </form>
      </header>

      {/* 4-5. Description beside the facts */}
      <div className="mt-8 grid gap-10 lg:grid-cols-[1.6fr_1fr]">
        <div>
          {/* 4. Description */}
          <section aria-labelledby="gioi-thieu">
            <h2 id="gioi-thieu" className="font-display text-xl font-semibold">
              Giới thiệu
            </h2>
            <p className="mt-3 leading-relaxed text-foreground/90">
              {place.description}
            </p>

            {place.openingHoursNote !== null && (
              <p className="mt-4 rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
                Lưu ý giờ mở cửa: {place.openingHoursNote}
              </p>
            )}
          </section>

          {/* 7. Menu */}
          <section aria-labelledby="menu" className="mt-10">
            <h2 id="menu" className="font-display text-xl font-semibold">
              Menu &amp; giá
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Giá vé đã nằm trong menu, không cộng thêm vào giá vé của địa điểm.
            </p>

            {menuItems.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                Địa điểm này không có menu.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface px-5">
                {menuItems.map((item) => (
                  <li
                    key={item.itemId}
                    className="flex items-baseline justify-between gap-4 py-3 text-sm"
                  >
                    <span className="min-w-0">
                      {item.name}{" "}
                      <span className="text-xs text-muted-foreground">
                        ({item.kind})
                      </span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {item.priceVnd === 0
                        ? "Miễn phí"
                        : formatVnd(item.priceVnd)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 6. Location map, from the persisted dataset coordinates. */}
          <PlaceDetailMap
            place={{
              name: place.name,
              district: place.district,
              address: place.address,
              lat: place.lat,
              lon: place.lon,
            }}
          />

          {/* 7. Opening hours */}
          <section aria-labelledby="gio-mo-cua" className="mt-10">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="gio-mo-cua"
                className="font-display text-xl font-semibold"
              >
                Giờ mở cửa
              </h2>
              {openDays !== undefined && openingHours !== null && (
                <p className="text-xs text-muted-foreground">
                  Mở {openDays}/{openingHours.length} ngày
                </p>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Theo giờ Việt Nam (UTC+7). Khung giờ kết thúc sau 24:00 nghĩa là
              sang ngày hôm sau.
            </p>

            {openingHours === null ? (
              <p className="mt-3 text-sm text-muted-foreground">
                Địa điểm này không có dữ liệu giờ mở cửa.
              </p>
            ) : (
              <dl className="mt-3 overflow-hidden rounded-lg border border-border bg-surface">
                {openingHours.map((day) => (
                  <div
                    key={day.weekday}
                    className="flex items-baseline justify-between gap-4 border-b border-border/70 px-5 py-2.5 text-sm last:border-b-0"
                  >
                    <dt className="text-muted-foreground">
                      {weekdayLabels.get(day.weekday) ?? day.weekday}
                    </dt>
                    <dd
                      className={
                        day.periods.length === 0
                          ? "text-muted-foreground"
                          : "font-medium tabular-nums"
                      }
                    >
                      {day.periods.length === 0
                        ? "Nghỉ"
                        : day.periods
                            .map(
                              (period) =>
                                `${period.start}–${period.end}${
                                  period.overnight ? " (hôm sau)" : ""
                                }`,
                            )
                            .join(", ")}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {/*
            Problem report: the brief's "report a problem on any stop". It
            sits at the end of the place's own content so a reader who has
            noticed something wrong finds it after the details they checked.
            The member comes from the token, so the form is only offered to a
            signed-in visitor; anyone else is sent to sign in by the action.
          */}
          <section aria-labelledby="bao-cao" className="mt-10">
            <h2 id="bao-cao" className="font-display text-xl font-semibold">
              Báo cáo vấn đề
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Địa điểm đóng cửa, sai giá, quá xa hay không phù hợp? Cho chúng
              tôi biết để dữ liệu được sửa.
            </p>
            <div className="mt-3">
              {token === null ? (
                <p className="text-sm text-muted-foreground">
                  <Link
                    href={`/login?next=${encodeURIComponent(`/places/${place.id}`)}`}
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    Đăng nhập
                  </Link>{" "}
                  để gửi báo cáo.
                </p>
              ) : (
                <ProblemReportForm
                  action={submitProblemReportAction}
                  places={[{ placeId: place.id, name: place.name }]}
                />
              )}
            </div>
            {token !== null && (
              <p className="mt-2 text-xs text-muted-foreground">
                <Link
                  href="/problem-reports"
                  className="underline underline-offset-4 hover:text-foreground"
                >
                  Báo cáo của tôi
                </Link>
              </p>
            )}
          </section>

          {/* 9. Review: only after a check-in, and only the member's own. */}
          <section aria-labelledby="danh-gia" className="mt-10">
            <h2 id="danh-gia" className="font-display text-xl font-semibold">
              Đánh giá
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Đánh giá 1–5 sao, chỉ mở sau khi bạn check-in ở đây. Đánh giá của
              bạn là riêng tư: chỉ bạn đọc được.
            </p>

            <div className="mt-3">
              {token === null ? (
                <p className="text-sm text-muted-foreground">
                  <Link
                    href={`/login?next=${encodeURIComponent(`/places/${place.id}`)}`}
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    Đăng nhập
                  </Link>{" "}
                  để check-in và đánh giá.
                </p>
              ) : !checkedIn ? (
                <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm text-muted-foreground">
                  Bạn cần check-in ở đây trước khi đánh giá.
                </p>
              ) : myReview === null ? (
                <ReviewForm
                  action={submitReviewAction}
                  placeId={place.id}
                  isEdit={false}
                />
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="text-sm">
                    Đánh giá của bạn:{" "}
                    <span className="font-medium">{myReview.rating}/5 sao</span>{" "}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      (cập nhật{" "}
                      {new Date(myReview.updatedAt).toLocaleString("vi-VN", {
                        timeZone: "Asia/Ho_Chi_Minh",
                      })}
                      )
                    </span>
                  </p>
                  <ReviewForm
                    action={submitReviewAction}
                    placeId={place.id}
                    rating={myReview.rating}
                    isEdit
                  />
                  <RemoveReviewForm
                    action={submitReviewAction}
                    placeId={place.id}
                  />
                </div>
              )}
            </div>
          </section>
        </div>

        {/*
          The facts column: sticky on desktop so it stays visible while the
          long sections scroll, and simply stacked on mobile.
        */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-lg border border-border bg-surface p-5 shadow-soft">
            <h2 className="font-display text-lg font-semibold">
              Thông tin nhanh
            </h2>

            {/* The three numbers a visitor scans first. */}
            <dl className="mt-4 grid grid-cols-2 gap-4">
              <div>
                <dt className="eyebrow">Vé</dt>
                <dd className="mt-1 font-display text-lg font-semibold">
                  {place.ticketPriceVnd === 0
                    ? "Miễn phí"
                    : formatVnd(place.ticketPriceVnd)}
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Thời gian</dt>
                <dd className="mt-1 font-display text-lg font-semibold">
                  {place.typicalDurationMin} phút
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Mức giá</dt>
                <dd className="mt-1 text-sm">
                  <span className="text-foreground">
                    {"₫".repeat(place.priceLevel)}
                  </span>
                  <span className="text-border">
                    {"₫".repeat(Math.max(0, 4 - place.priceLevel))}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="eyebrow">Không gian</dt>
                <dd className="mt-1 text-sm">
                  {place.indoorOutdoor === "indoor"
                    ? "Trong nhà"
                    : "Ngoài trời"}
                </dd>
              </div>
            </dl>

            <dl className="mt-5 space-y-2.5 border-t border-border/70 pt-4 text-sm">
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted-foreground">Loại</dt>
                <dd className="min-w-0">
                  {place.categoryVi}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({place.category})
                  </span>
                </dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted-foreground">Quận</dt>
                <dd className="min-w-0">{place.district}</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted-foreground">Địa chỉ</dt>
                <dd className="min-w-0 break-words">{place.address}</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted-foreground">Toạ độ</dt>
                <dd className="min-w-0 tabular-nums">
                  {place.lat}, {place.lon}
                  <span className="ml-1 text-xs text-muted-foreground">
                    ({place.coordPrecision})
                  </span>
                </dd>
              </div>
            </dl>
          </div>

          {/* 8. Sources */}
          {place.sources.length > 0 && (
            <section
              aria-labelledby="nguon"
              className="mt-4 rounded-lg border border-border bg-surface p-5"
            >
              <h2 id="nguon" className="font-display text-lg font-semibold">
                Nguồn
              </h2>
              <ul className="mt-3 space-y-2 text-sm">
                {place.sources.map((source) => (
                  <li key={source.url}>
                    <a
                      href={source.url}
                      className="break-all text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
                      rel="noreferrer"
                      target="_blank"
                    >
                      {source.url}
                    </a>{" "}
                    <Badge>{source.covers.join(", ")}</Badge>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="mt-6">
            <Link
              href="/places"
              className="text-sm text-muted-foreground hover:text-foreground hover:underline"
            >
              ← Về danh sách địa điểm
            </Link>
          </div>
        </aside>
      </div>

      <Attribution />
    </div>
  );
}
