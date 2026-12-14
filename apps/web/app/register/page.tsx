import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { signUp } from "../auth-actions";
import { Alert } from "../../components/ui/alert";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { SubmitButton } from "../../components/ui/submit-button";

export const metadata: Metadata = {
  title: "Đăng ký",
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
 * token stay on the server; the token is kept in an http-only cookie. The
 * error message comes from `searchParams`, so it is read inside a
 * `<Suspense>` boundary for the same reason as on the sign-in page.
 */
export default function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  return (
    <div className="mx-auto w-full max-w-sm px-4 py-12">
      <h1 className="text-2xl font-semibold">Đăng ký</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Tạo tài khoản để lập lịch trình cùng nhóm.
      </p>

      <Suspense fallback={null}>
        <RegisterMessage searchParams={searchParams} />
      </Suspense>

      <form action={signUp} className="mt-6 flex flex-col gap-4">
        <Field
          label="Tên hiển thị"
          hint="Tên này hiện với thành viên trong nhóm."
        >
          <Input
            type="text"
            name="displayName"
            required
            maxLength={50}
            autoComplete="nickname"
          />
        </Field>

        <Field label="Email">
          <Input
            type="email"
            name="email"
            required
            autoComplete="email"
            placeholder="ban@example.com"
          />
        </Field>

        <Field label="Mật khẩu" hint="8 đến 128 ký tự.">
          <Input
            type="password"
            name="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
          />
        </Field>

        <SubmitButton pendingLabel="Đang tạo tài khoản…" className="mt-1">
          Tạo tài khoản
        </SubmitButton>
      </form>

      <p className="mt-6 text-sm text-muted-foreground">
        Đã có tài khoản?{" "}
        <Link href="/login" className="font-medium text-primary underline">
          Đăng nhập
        </Link>
      </p>
    </div>
  );
}

async function RegisterMessage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const message = error === undefined ? null : ERROR_MESSAGES[error];

  if (message === null || message === undefined) {
    return null;
  }

  return (
    <Alert tone="error" className="mt-4">
      {message}
    </Alert>
  );
}
