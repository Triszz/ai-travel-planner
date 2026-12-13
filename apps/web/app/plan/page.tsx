import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getAccessToken } from "../../lib/session";
import { signOut } from "../auth-actions";
import { startPlanning } from "./actions";

export const metadata: Metadata = {
  title: "Lập lịch trình — AI Travel Planner",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  missing: "Nhập mô tả chuyến đi và ngày.",
  "no-draft":
    "Agent không tạo được lịch trình nào. Thử lại với mô tả ngắn hơn.",
  AGENT_RUN_FAILED:
    "Agent không chạy được lần này (model hoặc cấu hình). Kiểm tra lại rồi thử lại.",
};

/**
 * The planning request.
 *
 * One form starts the run: the agent's draft is stored as a private plan, and
 * the user is sent to confirmation 1. Nothing is shared at this point.
 */
export default async function PlanPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login");
  }

  const { error } = await searchParams;
  const message =
    error === undefined
      ? null
      : (ERROR_MESSAGES[error] ?? `Yêu cầu không được xử lý (${error}).`);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold">Lập lịch trình</h1>
        <form action={signOut}>
          <button type="submit" className="text-sm underline">
            Đăng xuất
          </button>
        </form>
      </header>

      {message !== null && (
        <p
          role="alert"
          className="mb-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {message}
        </p>
      )}

      <form
        action={startPlanning}
        className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Bạn muốn đi đâu, làm gì?</span>
          <textarea
            name="prompt"
            required
            rows={3}
            maxLength={2000}
            placeholder="Một ngày bảo tàng và quán cà phê ở Quận 1, khoảng 4 tiếng."
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Ngày đi</span>
          <input
            type="date"
            name="date"
            required
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Nhóm (tuỳ chọn)</span>
          <input
            type="text"
            name="groupId"
            placeholder="Id của nhóm nếu đi theo nhóm"
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
          <span className="text-xs text-zinc-500">
            Chỉ nhóm bạn là thành viên đang hoạt động mới dùng được.
          </span>
        </label>

        <button
          type="submit"
          className="mt-1 self-start rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Tạo lịch trình nháp
        </button>
      </form>

      <p className="mt-4 text-xs text-zinc-500">
        Kết quả là bản nháp riêng của bạn. Chưa ai khác trong nhóm thấy được cho
        tới khi bạn bấm Lưu.
      </p>

      <p className="mt-6 text-sm">
        <Link href="/" className="underline">
          Về trang chủ
        </Link>
      </p>
    </main>
  );
}
