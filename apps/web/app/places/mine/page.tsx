import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ApiError, getSavedPlaces } from "../../../lib/api";
import type { SavedPlaceListResponse } from "../../../lib/api";
import { getAccessToken } from "../../../lib/session";
import { EmptyState } from "../../../components/ui/state-message";
import { ErrorState } from "../../../components/ui/error-state";
import { Button } from "../../../components/ui/button";
import { toggleSavedPlaceAction } from "../actions";

export const metadata: Metadata = {
  title: "Địa điểm của tôi",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The member's want-to-go list.
 *
 * This is the list of places the member *intends* to visit. It is not the list
 * of places they have been to (that is a check-in) and not the places in a
 * plan. The page says so, because three different lists of places otherwise
 * look interchangeable.
 *
 * The token comes from the http-only cookie and the API resolves the member
 * from it, so this page has no way to request someone else's list.
 */
export default async function MyPlacesPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fplaces%2Fmine");
  }

  let list: SavedPlaceListResponse;

  try {
    list = await getSavedPlaces(token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fplaces%2Fmine");
    }

    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <ErrorState
          description="Danh sách địa điểm của bạn hiện không tải được. Vui lòng thử lại sau."
          homeHref="/places"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Tài khoản</p>
        <h1 className="display-title mt-2 text-3xl">Địa điểm của tôi</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Những nơi bạn muốn ghé. Đây là danh sách mong muốn, không phải những
          nơi bạn đã đến và cũng không phải các điểm trong một lịch trình.
        </p>
        <p className="mt-2 text-sm">
          <Link
            href="/places/visits"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Nơi đã đến và đánh giá
          </Link>
        </p>
      </header>

      {list.items.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title="Danh sách đang trống"
          description="Mở một địa điểm và chọn “Muốn ghé” để thêm nó vào đây."
          action={
            <Link href="/places">
              <Button variant="secondary">Tìm địa điểm</Button>
            </Link>
          }
        />
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">
            {list.total} địa điểm
          </p>
          <ul className="flex flex-col gap-3">
            {list.items.map((entry) => (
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
                </div>
                <form action={toggleSavedPlaceAction}>
                  <input type="hidden" name="placeId" value={entry.placeId} />
                  <input type="hidden" name="intent" value="remove" />
                  <Button type="submit" variant="ghost">
                    Bỏ khỏi danh sách
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
