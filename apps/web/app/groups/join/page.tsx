import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getAccessToken } from "../../../lib/session";
import { Alert } from "../../../components/ui/alert";
import { Card } from "../../../components/ui/card";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { SubmitButton } from "../../../components/ui/submit-button";
import { joinGroupAction } from "../actions";

export const metadata: Metadata = {
  title: "Tham gia nhóm",
};

/** Kept out of the static shell: it reads the session cookie and the query. */
export const instant = false;

const ERROR_MESSAGES: Record<string, string> = {
  invalid: "Dán link mời hoặc mã mời hợp lệ.",
  "not-found":
    "Link mời không hợp lệ, đã hết hạn hoặc đã bị thu hồi. Xin chủ nhóm một link mới.",
  failed: "Không tham gia được nhóm này. Kiểm tra lại link mời.",
  network: "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.",
};

/**
 * Joining a group with an invite.
 *
 * The invite token is the only thing the form sends; the joiner's identity is
 * the session, so there is no field for a user id. The token is a secret: it
 * travels in the POST body, not in a URL of this app.
 */
export default async function JoinGroupPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fgroups%2Fjoin");
  }

  const { token: prefilled, error } = await searchParams;
  const message = error === undefined ? null : ERROR_MESSAGES[error];

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Nhóm</p>
        <h1 className="display-title mt-2 text-3xl">Tham gia nhóm</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Dán link mời mà chủ nhóm gửi cho bạn. Bạn sẽ trở thành thành viên của
          nhóm đó.
        </p>
      </header>

      {message !== null && (
        <Alert tone="error" className="mb-4">
          {message}
        </Alert>
      )}

      <Card>
        <form action={joinGroupAction} className="flex flex-col gap-4">
          <Field
            label="Link mời hoặc mã mời"
            hint="Ví dụ https://…/groups/join?token=… hoặc chỉ mã 43 ký tự."
          >
            <Input
              name="invite"
              required
              defaultValue={prefilled ?? ""}
              placeholder="https://…/groups/join?token=…"
            />
          </Field>

          <div className="border-t border-border/70 pt-4">
            <SubmitButton pendingLabel="Đang tham gia…">
              Tham gia nhóm
            </SubmitButton>
          </div>
        </form>
      </Card>
    </div>
  );
}
