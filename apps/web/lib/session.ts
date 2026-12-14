import { cookies } from "next/headers";
import { redirect } from "next/navigation";

/**
 * The signed-in caller's access token.
 *
 * The token is kept in an http-only cookie, so it never reaches the browser
 * JavaScript and can never be read from a `NEXT_PUBLIC_*` value. Every server
 * component and server action reads it from here and sends it to the API.
 */

const COOKIE_NAME = "atp_access_token";

export async function getAccessToken(): Promise<string | null> {
  const store = await cookies();

  return store.get(COOKIE_NAME)?.value ?? null;
}

/**
 * The token, or a redirect to the sign-in page.
 *
 * A page that needs a session calls this instead of checking for `null`
 * itself: the check is identical everywhere, and `next` brings the user back
 * to where they were. It returns a token, so TypeScript also narrows the type
 * for the caller.
 */
export async function requireAccessToken(
  currentPath?: string,
): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect(
      currentPath === undefined
        ? "/login"
        : `/login?next=${encodeURIComponent(currentPath)}`,
    );
  }

  return token;
}

export async function setAccessToken(
  token: string,
  expiresInSeconds: number,
): Promise<void> {
  const store = await cookies();

  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: expiresInSeconds,
  });
}

export async function clearAccessToken(): Promise<void> {
  const store = await cookies();

  store.delete(COOKIE_NAME);
}
