import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ApiError, getCheckIns, getVisitMap } from "../../../lib/api";
import type { CheckInListResponse, VisitMapResponse } from "../../../lib/api";
import { getAccessToken } from "../../../lib/session";
import { EmptyState } from "../../../components/ui/state-message";
import { ErrorState } from "../../../components/ui/error-state";
import { Button } from "../../../components/ui/button";
import { VisitMap } from "../../../components/places/visit-map";
import { toggleCheckInAction } from "./actions";

export const metadata: Metadata = {
  title: "Nơi đã đến",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The visit map and the visits behind it.
 *
 * This page is fed by check-ins only. A want-to-go place is an intention and
 * does not appear here, which is the difference the page states out loud,
 * because the two lists of places otherwise look interchangeable.
 *
 * The token comes from the http-only cookie and the API resolves the member
 * from it, so this page has no way to request someone else's visits.
 */
export default async function VisitsPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fplaces%2Fvisits");
  }

  let visits: CheckInListResponse;
  let map: VisitMapResponse;

  try {
    [visits, map] = await Promise.all([getCheckIns(token), getVisitMap(token)]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fplaces%2Fvisits");
    }

    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <ErrorState
          description="Danh sách nơi đã đến hiện không tải được. Vui lòng thử lại sau."
          homeHref="/places"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Tài khoản</p>
        <h1 className="display-title mt-2 text-3xl">Nơi đã đến</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Những nơi bạn đã check-in. Đây là danh sách đã đến, khác với danh sách
          muốn ghé: một nơi chỉ nằm trong “Muốn ghé” sẽ không hiện ở đây, và
          đánh giá chỉ mở sau khi check-in.
        </p>
        <p className="mt-2 text-sm">
          <Link
            href="/places/mine"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Muốn ghé
          </Link>{" "}
          ·{" "}
          <Link
            href="/places"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Tìm địa điểm
          </Link>
        </p>
      </header>

      {visits.items.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title="Chưa có chuyến đi nào"
          description="Mở một địa điểm và chọn “Check-in” để ghi lại nơi bạn đã đến. Sau đó bạn có thể đánh giá nó."
          action={
            <Link href="/places">
              <Button variant="secondary">Tìm địa điểm</Button>
            </Link>
          }
        />
      ) : (
        <>
          <section aria-labelledby="ban-do" className="mb-8">
            <h2 id="ban-do" className="font-display text-xl font-semibold">
              Bản đồ
            </h2>
            <p className="mt-1 mb-3 text-xs text-muted-foreground">
              {map.points.length} trên bản đồ, {visits.total} chuyến đi đã ghi.
            </p>
            <VisitMap points={map.points} />
          </section>

          <section aria-labelledby="danh-sach">
            <h2 id="danh-sach" className="font-display text-xl font-semibold">
              Danh sách
            </h2>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">
              {visits.total} nơi
            </p>
            <ul className="flex flex-col gap-3">
              {visits.items.map((entry) => (
                <li
                  key={entry.placeId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-soft"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/places/${entry.placeId}`}
                      className="font-display text-base font-semibold text-foreground underline-offset-4 hover:underline"
                    >
                      {entry.name}
                    </Link>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {entry.categoryVi} · {entry.district}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                      Check-in{" "}
                      {new Date(entry.checkedInAt).toLocaleString("vi-VN", {
                        timeZone: "Asia/Ho_Chi_Minh",
                      })}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/places/${entry.placeId}`}>
                      <Button variant="secondary">Đánh giá</Button>
                    </Link>
                    <form action={toggleCheckInAction}>
                      <input
                        type="hidden"
                        name="placeId"
                        value={entry.placeId}
                      />
                      <input type="hidden" name="intent" value="remove" />
                      <Button type="submit" variant="ghost">
                        Bỏ check-in
                      </Button>
                    </form>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
