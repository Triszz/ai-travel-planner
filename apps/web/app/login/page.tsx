import type { Metadata } from "next";
import Link from "next/link";

import { signIn } from "../auth-actions";

export const metadata: Metadata = {
  title: "Đăng nhập — AI Travel Planner",
};

const ERROR_MESSAGES: Record<string, string> = {
  missing: "Nhập email và mật khẩu.",
  invalid: "Email hoặc mật khẩu không đúng.",
};

/**
 * The sign-in page.
 *
 * The form posts to a server action, so the token is set as an http-only
 * cookie on the server and never passes through the browser.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const message = error === undefined ? null : (ERROR_MESSAGES[error] ?? null);

  return (
    <main className="mx-auto w-full max-w-sm px-4 py-12">
      <h1 className="text-2xl font-semibold">Đăng nhập</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Lập lịch trình cần một tài khoản của nhóm.
      </p>

      {message !== null && (
        <p
          role="alert"
          className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {message}
        </p>
      )}

      <form action={signIn} className="mt-6 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Email</span>
          <input
            type="email"
            name="email"
            required
            autoComplete="email"
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Mật khẩu</span>
          <input
            type="password"
            name="password"
            required
            autoComplete="current-password"
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

        <button
          type="submit"
          className="rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Đăng nhập
        </button>
      </form>

      <p className="mt-6 text-sm">
        Chưa có tài khoản?{" "}
        <Link href="/register" className="underline">
          Đăng ký
        </Link>
      </p>
      <p className="mt-2 text-sm">
        <Link href="/" className="underline">
          Về trang chủ
        </Link>
      </p>
    </main>
  );
}
