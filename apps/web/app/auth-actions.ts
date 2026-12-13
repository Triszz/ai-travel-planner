"use server";

import { redirect } from "next/navigation";

import { login } from "../lib/api";
import { clearAccessToken, setAccessToken } from "../lib/session";

/**
 * Signs in and keeps the token in an http-only cookie.
 *
 * The password is only ever sent from the server to the API; the token is
 * never put in the page, so no browser script can read it.
 */
export async function signIn(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (email === "" || password === "") {
    redirect("/login?error=missing");
  }

  let failure: string | null = null;

  try {
    const result = await login(email, password);

    await setAccessToken(result.accessToken, result.expiresIn);
  } catch {
    failure = "invalid";
  }

  if (failure !== null) {
    redirect(`/login?error=${failure}`);
  }

  redirect("/plan");
}

export async function signOut(): Promise<void> {
  await clearAccessToken();
  redirect("/login");
}
