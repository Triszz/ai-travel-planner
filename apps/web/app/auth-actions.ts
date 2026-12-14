"use server";

import { redirect } from "next/navigation";

import { ApiError, login, register } from "../lib/api";
import { clearAccessToken, setAccessToken } from "../lib/session";

/**
 * The path to return to after signing in.
 *
 * It arrives from the URL, so it is attacker-controlled: only a path inside
 * this site is accepted. A value like `//evil.example` or `https://...` would
 * otherwise turn the login form into an open redirect, so anything that is not
 * a single-slash relative path falls back to the planning page.
 */
function safeNext(raw: FormDataEntryValue | null): string {
  const value = typeof raw === "string" ? raw.trim() : "";

  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  ) {
    return "/plan";
  }

  return value;
}

/**
 * Signs in and keeps the token in an http-only cookie.
 *
 * The password is only ever sent from the server to the API; the token is
 * never put in the page, so no browser script can read it.
 */
export async function signIn(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = safeNext(formData.get("next"));

  if (email === "" || password === "") {
    redirect(`/login?error=missing&next=${encodeURIComponent(next)}`);
  }

  let failure: string | null = null;

  try {
    const result = await login(email, password);

    await setAccessToken(result.accessToken, result.expiresIn);
  } catch {
    failure = "invalid";
  }

  if (failure !== null) {
    redirect(`/login?error=${failure}&next=${encodeURIComponent(next)}`);
  }

  redirect(next);
}

export async function signOut(): Promise<void> {
  await clearAccessToken();
  redirect("/login");
}

/**
 * Creates an account and signs in with it in one step.
 *
 * The API returns the access token of the new user, so the same http-only
 * cookie as `signIn` is set and the user lands on the planning page instead
 * of being asked for the password again.
 */
export async function signUp(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const displayName = String(formData.get("displayName") ?? "").trim();

  if (email === "" || password === "" || displayName === "") {
    redirect("/register?error=missing");
  }

  let failure: string | null = null;

  try {
    const result = await register(email, password, displayName);

    await setAccessToken(result.accessToken, result.expiresIn);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      failure = "email-taken";
    } else if (error instanceof ApiError && error.status === 400) {
      failure = "invalid";
    } else {
      throw error;
    }
  }

  if (failure !== null) {
    redirect(`/register?error=${failure}`);
  }

  redirect("/plan");
}
