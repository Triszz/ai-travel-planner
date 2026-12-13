import type { Metadata } from "next";
import Link from "next/link";

import { signUp } from "../auth-actions";

export const metadata: Metadata = {
  title: "Đăng ký — AI Travel Planner",
};

const ERROR_MESSAGES: Record<string, string> = {
  missing: "Nhập tên hiển thị, email và mật khẩu.",
  invalid: "Thông tin chưa hợp lệ: email đúng định dạng, mật khẩu 8–128 ký tự.",
  "email-taken": "Email này đã có tài khoản. Hãy đăng nhập.",
};

/**
 * The sign-up page.
 *
 * Like sign-in, the form posts to a server action, so the password and the
 * token stay on the server; the token is kept in an http-only cookie.
 */
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const message = error === undefined ? null : (ERROR_MESSAGES[error] ?? null);

  return (
    <main className="mx-auto w-full max-w-sm px-4 py-12">
      <h1 className="text-2xl font-semibold">Đăng ký</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Tạo tài khoản để lập lịch trình cùng nhóm.
      </p>

      {message !== null && (
        <p
          role="alert"
          className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {message}
        </p>
      )}

      <form action={signUp} className="mt-6 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Tên hiển thị</span>
          <input
            type="text"
            name="displayName"
            required
            maxLength={50}
            autoComplete="nickname"
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
        </label>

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
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            className="rounded border border-zinc-300 px-2 py-1.5"
          />
          <span className="text-xs text-zinc-500">8 đến 128 ký tự.</span>
        </label>

        <button
          type="submit"
          className="rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Tạo tài khoản
        </button>
      </form>

      <p className="mt-6 text-sm">
        Đã có tài khoản?{" "}
        <Link href="/login" className="underline">
          Đăng nhập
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
