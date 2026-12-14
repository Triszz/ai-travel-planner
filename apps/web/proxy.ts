import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const DEFAULT_API_URL = "http://127.0.0.1:3001";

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
