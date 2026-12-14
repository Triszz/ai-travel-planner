import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";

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

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Chuyến đi mới</p>
        <h1 className="display-title mt-2 text-3xl">Lập lịch trình</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Mô tả chuyến đi, agent sẽ gợi ý các điểm dừng. Bạn xem lại ở hai bước
          tiếp theo trước khi lưu.
        </p>
      </header>

      <PlanningForm action={startPlanning} today={todayInVietnam()} />
    </div>
  );
}
