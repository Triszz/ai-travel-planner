import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { getAccessToken } from "../../lib/session";
import { messageForProblem } from "../../lib/problems";
import { Alert } from "../../components/ui/alert";
import { Card } from "../../components/ui/card";
import { Field } from "../../components/ui/field";
import { Input, Textarea } from "../../components/ui/input";
import { SubmitButton } from "../../components/ui/submit-button";
import { startPlanning } from "./actions";

export const metadata: Metadata = {
  title: "Lập lịch trình",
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
 * the user is sent to confirmation 1. Nothing is shared at this point, and a
 * group is optional here: it is only required before Save.
 *
 * An agent run can take up to 90 seconds, so the page says so and the submit
 * button cannot be pressed twice.
 */
export default async function PlanPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fplan");
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Lập lịch trình</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Mô tả chuyến đi, agent sẽ gợi ý các điểm dừng. Bạn xem lại ở hai bước
          tiếp theo trước khi lưu.
        </p>
      </header>

      <Suspense fallback={null}>
        <PlanError searchParams={searchParams} />
      </Suspense>

      <Card>
        <form action={startPlanning} className="flex flex-col gap-4">
          <Field label="Bạn muốn đi đâu, làm gì?">
            <Textarea
              name="prompt"
              required
              rows={3}
              maxLength={2000}
              placeholder="Một ngày bảo tàng và quán cà phê ở Quận 1, khoảng 4 tiếng."
            />
          </Field>

          <Field label="Ngày đi">
            <Input type="date" name="date" required />
          </Field>

          <Field
            label="Nhóm (tuỳ chọn)"
            hint="Có thể để trống ở bước này, nhưng phải chọn nhóm trước khi Lưu. Chỉ nhóm bạn là thành viên đang hoạt động mới dùng được."
          >
            <Input
              type="text"
              name="groupId"
              placeholder="Id của nhóm nếu đi theo nhóm"
            />
          </Field>

          <SubmitButton
            pendingLabel="Đang lập lịch trình…"
            className="self-start"
          >
            Tạo lịch trình nháp
          </SubmitButton>

          <p className="text-xs text-muted-foreground">
            Quá trình này có thể mất tới 90 giây. Đừng tải lại trang khi đang
            chờ.
          </p>
        </form>
      </Card>

      <p className="mt-4 text-xs text-muted-foreground">
        Kết quả là bản nháp riêng của bạn. Chưa ai khác trong nhóm thấy được cho
        tới khi bạn bấm Lưu.
      </p>

      <p className="mt-6 text-sm">
        <Link href="/" className="underline">
          Về trang chủ
        </Link>
      </p>
    </div>
  );
}

async function PlanError({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  if (error === undefined) {
    return null;
  }

  const message =
    ERROR_MESSAGES[error] ??
    messageForProblem({
      status: 400,
      code: error,
    });

  return (
    <Alert tone="error" className="mb-4">
      {message}
    </Alert>
  );
}
