import { cookies } from "next/headers";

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
