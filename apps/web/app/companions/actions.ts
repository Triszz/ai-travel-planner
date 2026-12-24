"use server";

import { redirect } from "next/navigation";

import {
  blockCompanion,
  optInCompanions,
  optOutCompanions,
  reportCompanion,
  unblockCompanion,
} from "../../lib/companions-api";
import type { CompanionReportCategory } from "../../lib/companions-api";
import { COMPANION_REPORT_CATEGORIES } from "../../lib/companions-api";
import { getAccessToken } from "../../lib/session";

/**
 * Travel Companions mutations run as server actions.
 *
 * Each one re-reads the http-only cookie and sends no caller id: the API
 * resolves the member from the signed token. A target id is the only user id a
 * form may carry, and the API checks it (never yourself, must exist).
 */

const NEXT = "/companions";

async function tokenOrRedirect(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(NEXT)}`);
  }

  return token;
}

async function runMutation(
  success: string,
  action: (token: string) => Promise<void>,
): Promise<void> {
  const token = await tokenOrRedirect();
  let failed = false;

  try {
    await action(token);
  } catch {
    failed = true;
  }

  // `redirect` throws a control-flow error, so it stays outside the try/catch.
  redirect(failed ? `${NEXT}?error=1` : `${NEXT}?${success}=1`);
}

export async function optInAction(): Promise<void> {
  await runMutation("joined", async (token) => {
    await optInCompanions(token);
  });
}

export async function optOutAction(): Promise<void> {
  await runMutation("left", async (token) => {
    await optOutCompanions(token);
  });
}

export async function blockAction(formData: FormData): Promise<void> {
  const userId = String(formData.get("userId") ?? "");

  if (userId === "") {
    redirect(`${NEXT}?error=1&invalid=userId`);
  }

  await runMutation("blocked", async (token) => {
    await blockCompanion(token, userId);
  });
}

export async function unblockAction(formData: FormData): Promise<void> {
  const userId = String(formData.get("userId") ?? "");

  if (userId === "") {
    redirect(`${NEXT}?error=1&invalid=userId`);
  }

  await runMutation("unblocked", async (token) => {
    await unblockCompanion(token, userId);
  });
}

export async function reportAction(formData: FormData): Promise<void> {
  const userId = String(formData.get("userId") ?? "");
  const category = String(formData.get("category") ?? "");
  const detail = String(formData.get("detail") ?? "").trim();

  // The same bounds the API enforces, so a bad form is refused before a call.
  if (
    userId === "" ||
    detail === "" ||
    detail.length > 500 ||
    !(COMPANION_REPORT_CATEGORIES as readonly string[]).includes(category)
  ) {
    redirect(`${NEXT}?error=1&invalid=report`);
  }

  await runMutation("reported", async (token) => {
    await reportCompanion(token, {
      userId,
      category: category as CompanionReportCategory,
      detail,
    });
  });
}
