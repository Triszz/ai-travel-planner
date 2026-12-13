"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";

import {
  ApiError,
  createDraft,
  getDraft,
  runAgent,
  saveDraft,
  updateDraft,
} from "../../lib/api";
import type { Schedule, ScheduleStop } from "../../lib/api";
import { getAccessToken } from "../../lib/session";

/**
 * The server actions of the two confirmations.
 *
 * Every action re-reads the token from the http-only cookie and re-checks that
 * the user is signed in: an action is reachable by a direct POST, so the page
 * that rendered the form is never the authority.
 */

async function requireToken(): Promise<string> {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login");
  }

  return token;
}

function readStop(formData: FormData, index: number): ScheduleStop | null {
  const placeId = String(formData.get(`placeId-${index}`) ?? "");
  const startAt = String(formData.get(`startAt-${index}`) ?? "");
  const endAt = String(formData.get(`endAt-${index}`) ?? "");
  const date = String(formData.get(`date-${index}`) ?? "");
  const items = String(formData.get(`items-${index}`) ?? "");

  if (placeId === "" || date === "" || startAt === "" || endAt === "") {
    return null;
  }

  let selectedItems: ScheduleStop["selectedItems"] = [];

  try {
    selectedItems = JSON.parse(items) as ScheduleStop["selectedItems"];
  } catch {
    selectedItems = [];
  }

  return {
    placeId,
    startAt: `${date}T${startAt}:00+07:00`,
    endAt: `${date}T${endAt}:00+07:00`,
    selectedItems,
  };
}

/** Builds a schedule from the stops the form kept, grouped by day. */
function readSchedule(formData: FormData): Schedule {
  const days = new Map<string, ScheduleStop[]>();
  const count = Number(formData.get("stopCount") ?? 0);

  for (let index = 0; index < count; index += 1) {
    if (formData.get(`keep-${index}`) === null) {
      continue;
    }

    const stop = readStop(formData, index);
    const date = String(formData.get(`date-${index}`) ?? "");

    if (stop === null) {
      continue;
    }

    const stops = days.get(date) ?? [];

    stops.push(stop);
    days.set(date, stops);
  }

  return {
    days: [...days.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, stops]) => ({ date, stops })),
  };
}

/** Starts the agent run, stores its draft, and opens confirmation 1. */
export async function startPlanning(formData: FormData): Promise<void> {
  const token = await requireToken();
  const prompt = String(formData.get("prompt") ?? "").trim();
  const date = String(formData.get("date") ?? "");
  const groupId = String(formData.get("groupId") ?? "").trim();

  if (prompt === "" || date === "") {
    redirect("/plan?error=missing");
  }

  let planId: string;

  try {
    const run = await runAgent(token, {
      prompt,
      date,
      ...(groupId === "" ? {} : { groupId }),
    });

    if (run.draft === null) {
      redirect("/plan?error=no-draft");
    }

    const draft = await createDraft(token, {
      schedule: run.draft,
      ...(groupId === "" ? {} : { groupId }),
    });

    planId = draft.planId;
  } catch (error) {
    if (error instanceof ApiError) {
      redirect(`/plan?error=${encodeURIComponent(error.code)}`);
    }

    throw error;
  }

  redirect(`/plan/${planId}/candidates`);
}

/**
 * Confirmation 1: the user pins or removes candidates.
 *
 * The form sends back exactly the stops that survived, so a removed place is
 * absent from the new revision and a pinned one is present.
 */
export async function confirmCandidates(formData: FormData): Promise<void> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  const etag = String(formData.get("etag") ?? "");
  const schedule = readSchedule(formData);

  if (schedule.days.length === 0) {
    redirect(`/plan/${planId}/candidates?error=empty`);
  }

  try {
    await updateDraft(token, planId, etag, schedule);
  } catch (error) {
    if (error instanceof ApiError) {
      redirect(
        `/plan/${planId}/candidates?error=${encodeURIComponent(error.code)}`,
      );
    }

    throw error;
  }

  redirect(`/plan/${planId}/review`);
}

/**
 * Confirmation 2: the user reviewed and edited the schedule, then pressed
 * Save. The backend revalidates the exact revision being saved.
 */
export async function confirmAndSave(formData: FormData): Promise<void> {
  const token = await requireToken();
  const planId = String(formData.get("planId") ?? "");
  const etag = String(formData.get("etag") ?? "");
  const groupId = String(formData.get("groupId") ?? "");
  const schedule = readSchedule(formData);

  if (schedule.days.length === 0) {
    redirect(`/plan/${planId}/review?error=empty`);
  }

  try {
    // The edit is its own revision, so Save validates what the user sees.
    const edited = await updateDraft(token, planId, etag, schedule);

    // One key per logical Save: a retry after a timeout reuses it, and the
    // backend answers a second press with the same publication.
    await saveDraft(token, planId, edited.etag, randomUUID());
  } catch (error) {
    if (error instanceof ApiError) {
      redirect(
        `/plan/${planId}/review?error=${encodeURIComponent(error.code)}`,
      );
    }

    throw error;
  }

  redirect(groupId === "" ? "/plan" : `/groups/${groupId}`);
}

/** Reads the draft for a page, so the page and the action agree on the ETag. */
export async function loadDraft(planId: string) {
  const token = await requireToken();

  return getDraft(token, planId);
}
