import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";

import { ApiError, listGroups, openRequest, searchPlaces } from "../../lib/api";
import { loadActiveGroup } from "../../lib/active-group";
import type { GroupChoice } from "../../lib/group-selection";
import { getAccessToken } from "../../lib/session";
import { todayInVietnam } from "../../lib/validation";
import { PlanningForm } from "../../components/travel/planning-form";
import { startPlanning } from "./actions";

export const metadata: Metadata = {
  title: "Lập lịch trình",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The planning request.
 *
 * One form starts the run: the agent's draft is stored as a private plan, and
 * the user is sent to confirmation 1. Nothing is shared at this point.
 *
 * The date is today in Vietnam by default and cannot be set earlier, and the
 * group is required: a plan always belongs to a group. The form itself is a
 * client component, because an error has to keep what the user typed without
 * putting the prompt in the URL.
 */
export default async function PlanPage() {
  // The date is "now", so the page cannot be prerendered: it is rendered per
  // request, before it reads the clock and the session cookie.
  await connection();

  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fplan");
  }

  // The groups come from the API for this session, and the selection is kept
  // only if it is one of them: a stale id is shown as stale, never swapped.
  let choice: GroupChoice;
  let groups: Awaited<ReturnType<typeof listGroups>>;

  try {
    ({ groups, choice } = await loadActiveGroup(token));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fplan");
    }

    throw error;
  }

  // The starting point is picked by name. Place information is public and the
  // dataset fits in one page; if the list cannot be loaded the form falls back
  // to typing an id, so planning is never blocked by it.
  let places: { id: string; name: string; district: string }[] = [];

  try {
    const result = await searchPlaces({ limit: "200" });

    places = result.items
      .map((place) => ({
        id: place.id,
        name: place.name,
        district: place.district,
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "vi"));
  } catch {
    places = [];
  }

  // Opening this page is the start of one measured request in agent mode. The
  // API mints the id and records `request.opened` with its own clock; the page
  // only carries it. A failure to open one leaves the page fully usable and
  // the request unmeasured.
  const opened = await openRequest(token, "agent");

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Chuyến đi mới</p>
        <h1 className="display-title mt-2 text-3xl">Lập lịch trình</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Mô tả chuyến đi, agent sẽ gợi ý các điểm dừng. Bạn xem lại ở hai bước
          tiếp theo trước khi lưu.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/plan/manual" className="underline">
            Hoặc tự chọn điểm dừng (không dùng agent)
          </Link>
        </p>
      </header>

      <PlanningForm
        action={startPlanning}
        today={todayInVietnam()}
        groups={groups.map((group) => ({
          id: group.id,
          name: group.name,
        }))}
        choice={choice}
        places={places}
        requestId={opened?.requestId ?? ""}
        mode={opened?.mode ?? ""}
      />
    </div>
  );
}
