import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { signIn } from "../auth-actions";
import { Alert } from "../../components/ui/alert";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { SubmitButton } from "../../components/ui/submit-button";

export const metadata: Metadata = {
  title: "Đăng nhập",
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
 *
 * The message and the return path are read from `searchParams`, which is
 * request data: with Cache Components it has to be inside a `<Suspense>`
 * boundary, or the whole route would block the build.
 */
export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  return (
    <div className="mx-auto w-full max-w-sm px-4 py-12">
      <h1 className="text-2xl font-semibold">Đăng nhập</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Lập lịch trình cần một tài khoản của nhóm.
      </p>

      <Suspense fallback={null}>
        <LoginMessage searchParams={searchParams} />
      </Suspense>

      <form action={signIn} className="mt-6 flex flex-col gap-4">
        <Suspense fallback={null}>
          <NextField searchParams={searchParams} />
        </Suspense>

        <Field label="Email">
          <Input
            type="email"
            name="email"
            required
            autoComplete="email"
            placeholder="ban@example.com"
          />
        </Field>

        <Field label="Mật khẩu">
          <Input
            type="password"
            name="password"
            required
            autoComplete="current-password"
          />
        </Field>

        <SubmitButton pendingLabel="Đang đăng nhập…" className="mt-1">
          Đăng nhập
        </SubmitButton>
      </form>

      <p className="mt-6 text-sm text-muted-foreground">
        Chưa có tài khoản?{" "}
        <Link href="/register" className="font-medium text-primary underline">
          Đăng ký
        </Link>
      </p>
    </div>
  );
}

/** Carries the return path through the submit, so a failure keeps it. */
async function NextField({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;

  if (next === undefined || next === "") {
    return null;
  }

  return <input type="hidden" name="next" value={next} />;
}

async function LoginMessage({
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
