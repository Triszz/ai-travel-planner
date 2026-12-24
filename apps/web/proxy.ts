import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const DEFAULT_API_URL = "http://127.0.0.1:3001";

/**
 * Path segments under `/places/` that are pages, not place ids.
 *
 * The matcher is `/places/:placeId`, which matches these too, so they are
 * listed here instead of being sent to the API as if they were places.
 */
const RESERVED_SEGMENTS = new Set(["mine", "visits"]);

function apiUrl(): string {
  const value = process.env.NEXT_PUBLIC_API_URL;

  if (value === undefined || value.trim() === "") {
    return DEFAULT_API_URL;
  }

  return value.replace(/\/+$/, "");
}

/**
 * Gives an unknown place a real `404` status.
 *
 * With Cache Components the page shell is streamed before the page's own
 * `notFound()` runs, and the status is fixed once streaming starts, so the
 * response is `200` even when the UI says "not found". Checking the id here,
 * before rendering, is the documented way to keep the status correct.
 *
 * Only an API `404` is treated as a missing place. Any other outcome (a `500`,
 * a network failure) falls through to the page, which shows its own error
 * state: a broken backend must not look like missing data.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const placeId = request.nextUrl.pathname.slice("/places/".length);

  // `/places/mine` is a page of its own, not a place. The matcher is one
  // segment wide and cannot tell the two apart, so the reserved segment is
  // skipped here; without this the page would be rewritten to the 404.
  if (RESERVED_SEGMENTS.has(placeId)) {
    return NextResponse.next();
  }

  try {
    const response = await fetch(
      `${apiUrl()}/api/v1/places/${encodeURIComponent(placeId)}`,
      { method: "HEAD" },
    );

    if (response.status === 404) {
      return NextResponse.rewrite(new URL("/_not-found", request.url), {
        status: 404,
      });
    }
  } catch {
    // The API is unreachable: let the page render its error state.
  }

  return NextResponse.next();
}

export const config = {
  matcher: "/places/:placeId",
};
