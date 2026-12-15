"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Alert } from "../ui/alert";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { SubmitButton } from "../ui/submit-button";
import { initialGroupFormState } from "../../lib/group-form";
import type { GroupFormState } from "../../lib/group-form";

/**
 * The create-group form.
 *
 * A client component only so `useActionState` can keep what was typed when the
 * action returns an error; the request itself is made by the server action,
 * which sends the name and the total and nothing else. The owner is whoever
 * the session says, so there is no field for it.
 */
export function CreateGroupForm({
  action,
}: {
  action: (
    state: GroupFormState,
    formData: FormData,
  ) => Promise<GroupFormState>;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialGroupFormState(),
  );

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {state.error !== null && <Alert tone="error">{state.error}</Alert>}

      <Field
        label="Tên nhóm"
        hint="Tối đa 80 ký tự, ví dụ “Nhóm Sài Gòn cuối tuần”."
        error={state.fieldErrors.name}
      >
        <Input
          name="name"
          required
          maxLength={80}
          defaultValue={state.values.name}
          placeholder="Nhóm Sài Gòn cuối tuần"
          aria-invalid={state.fieldErrors.name !== undefined}
        />
      </Field>

      <Field
        label="Ngân sách nhóm (VND)"
        hint="Tổng tiền cả nhóm có thể chi cho một lịch trình. Mỗi thành viên còn có mức chi riêng."
        error={state.fieldErrors.totalBudgetVnd}
      >
        <Input
          name="totalBudgetVnd"
          required
          inputMode="numeric"
          pattern="[0-9]*"
          defaultValue={state.values.totalBudgetVnd}
          placeholder="4000000"
          aria-invalid={state.fieldErrors.totalBudgetVnd !== undefined}
        />
      </Field>

      <div className="mt-1 flex items-center gap-3 border-t border-border/70 pt-4">
        <SubmitButton pendingLabel="Đang tạo nhóm…">Tạo nhóm</SubmitButton>
        <Link href="/groups" className="text-sm underline">
          Quay lại
        </Link>
      </div>

      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          Đang tạo nhóm…
        </p>
      )}
    </form>
  );
}
