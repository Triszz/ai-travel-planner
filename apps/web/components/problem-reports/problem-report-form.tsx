"use client";

import { useActionState, useState } from "react";

import { Alert } from "../ui/alert";
import { SubmitButton } from "../ui/submit-button";
import {
  initialProblemReportFormState,
  MAX_DETAIL_LENGTH,
  PROBLEM_CATEGORIES,
  validateProblemReport,
} from "../../lib/problem-report-form";
import type { ProblemReportFormState } from "../../lib/problem-report-form";

/**
 * The "report a problem" form.
 *
 * The member is never a field: the API takes the reporter from the token, so
 * this form can only ever write a report for the signed-in member.
 *
 * One place is a hidden field; several are a select, because a run's draft has
 * many stops and the member picks the one they mean.
 *
 * `runId` is a hidden field rendered only when the page has a real agent run.
 * Without one the field is absent, and the report is stored with no run rather
 * than with a made-up id.
 *
 * The category is a select and the detail a textarea, so the form works
 * without JavaScript; the client-side check only avoids an obvious round trip,
 * and the API validates everything again.
 */
export function ProblemReportForm({
  action,
  places,
  runId,
}: {
  action: (
    state: ProblemReportFormState,
    formData: FormData,
  ) => Promise<ProblemReportFormState>;
  /** The place or places this form can report on. */
  places: readonly { readonly placeId: string; readonly name: string }[];
  runId?: string;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    initialProblemReportFormState(),
  );

  // The inputs are controlled so the submit button can react as the member
  // types. The server state seeds them, and a new server state replaces them:
  // on success that clears the form, on an error it restores what was sent.
  // Adjusting during render is React's own pattern for this; an effect would
  // render once with stale values first.
  const [seen, setSeen] = useState(state);
  const [category, setCategory] = useState(state.category);
  const [detail, setDetail] = useState(state.detail);

  if (seen !== state) {
    setSeen(state);
    setCategory(state.category);
    setDetail(state.detail);
  }

  const clientProblem = validateProblemReport(category, detail);
  const single = places.length === 1 ? places[0] : undefined;

  return (
    <form action={formAction} className="flex flex-col gap-3">
      {single !== undefined ? (
        <input type="hidden" name="placeId" value={single.placeId} />
      ) : (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Địa điểm</span>
          <select
            name="placeId"
            className="rounded-md border border-border bg-surface px-3 py-2"
          >
            {places.map((place) => (
              <option key={place.placeId} value={place.placeId}>
                {place.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {runId !== undefined && runId !== "" && (
        <input type="hidden" name="runId" value={runId} />
      )}

      {state.result === "created" && (
        <Alert tone="success">
          Đã gửi báo cáo. Cảm ơn bạn đã giúp dữ liệu chính xác hơn.
        </Alert>
      )}
      {state.result === "duplicate" && (
        <Alert tone="info">
          Bạn đã báo cáo vấn đề này rồi, nên không có thêm bản ghi mới.
        </Alert>
      )}
      {state.error !== null && <Alert tone="error">{state.error}</Alert>}
      {state.fieldError !== null && (
        <Alert tone="error">{state.fieldError}</Alert>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Loại vấn đề</span>
        <select
          name="category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          className="rounded-md border border-border bg-surface px-3 py-2"
        >
          <option value="">Chọn một loại…</option>
          {PROBLEM_CATEGORIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Mô tả</span>
        <textarea
          name="detail"
          rows={3}
          maxLength={MAX_DETAIL_LENGTH}
          value={detail}
          onChange={(event) => setDetail(event.target.value)}
          placeholder="Ví dụ: quán đã đóng cửa từ tuần trước; giá vé niêm yết là 50.000đ chứ không phải 30.000đ."
          className="rounded-md border border-border bg-surface px-3 py-2"
        />
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel="Đang gửi…"
          disabled={pending || clientProblem !== null}
        >
          Gửi báo cáo
        </SubmitButton>
        {runId !== undefined && runId !== "" && (
          <span className="text-xs text-muted-foreground">
            Gắn với lượt chạy {runId.slice(0, 8)}…
          </span>
        )}
      </div>
    </form>
  );
}
