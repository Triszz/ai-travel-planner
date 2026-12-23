import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ApiError } from "../../lib/api";
import {
  getCompanionState,
  listCompanionBlocks,
  listCompanionCandidates,
  listMyCompanionReports,
} from "../../lib/companions-api";
import type {
  CompanionBlock,
  CompanionCandidateList,
  CompanionReport,
  CompanionState,
} from "../../lib/companions-api";
import {
  candidatesEmptyMessage,
  optInLabel,
  REPORT_CATEGORY_LABELS,
  scoreBand,
} from "../../lib/companions";
import { COMPANION_REPORT_CATEGORIES } from "../../lib/companions-api";
import { formatDateTime } from "../../lib/format";
import { getAccessToken } from "../../lib/session";
import { Badge } from "../../components/ui/badge";
import { Card } from "../../components/ui/card";
import { EmptyState } from "../../components/ui/state-message";
import {
  blockAction,
  optInAction,
  optOutAction,
  reportAction,
  unblockAction,
} from "./actions";

export const metadata: Metadata = { title: "Bạn đồng hành" };

/** This page reads the http-only session cookie. */
export const instant = false;

const BAND_TONE: Record<
  "high" | "medium" | "low",
  "success" | "warning" | "neutral"
> = {
  high: "success",
  medium: "warning",
  low: "neutral",
};

interface CompanionsContentProps {
  state: CompanionState;
  candidates: CompanionCandidateList | null;
  blocks: readonly CompanionBlock[];
  reports: readonly CompanionReport[];
  query: Record<string, string | string[] | undefined>;
}

function Flag({
  query,
  name,
  message,
  tone,
}: {
  query: Record<string, string | string[] | undefined>;
  name: string;
  message: string;
  tone: "success" | "danger" | "warning";
}) {
  if (query[name] === undefined) {
    return null;
  }

  return <Badge tone={tone}>{message}</Badge>;
}

/** The rendered page. Data loading stays in the page so errors are one place. */
function CompanionsContent({
  state,
  candidates,
  blocks,
  reports,
  query,
}: CompanionsContentProps) {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Cộng đồng</p>
        <h1 className="display-title mt-2 text-3xl">Bạn đồng hành</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Chỉ những thành viên đã chủ động tham gia mới được ghép đôi. Điểm phù
          hợp được tính từ sở thích cả hai đã khai báo.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge tone={state.optedIn ? "success" : "neutral"}>
            {optInLabel(state.optedIn)}
          </Badge>
          <Flag
            query={query}
            name="joined"
            message="Đã tham gia."
            tone="success"
          />
          <Flag
            query={query}
            name="left"
            message="Đã rời khỏi."
            tone="success"
          />
          <Flag
            query={query}
            name="blocked"
            message="Đã chặn."
            tone="success"
          />
          <Flag
            query={query}
            name="unblocked"
            message="Đã bỏ chặn."
            tone="success"
          />
          <Flag
            query={query}
            name="reported"
            message="Đã gửi báo cáo."
            tone="success"
          />
          {query.error !== undefined && (
            <Badge tone="danger">
              Không thực hiện được. Kiểm tra nội dung hoặc quyền của bạn.
            </Badge>
          )}
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="candidates-heading" className="space-y-4">
          <h2
            id="candidates-heading"
            className="font-display text-xl font-semibold"
          >
            Người đồng hành tiềm năng
          </h2>

          {candidates === null ? (
            <EmptyState
              headingLevel={2}
              description={candidatesEmptyMessage(state.optedIn)}
            />
          ) : candidates.items.length === 0 ? (
            <EmptyState
              headingLevel={2}
              description={candidatesEmptyMessage(true)}
            />
          ) : (
            <ul className="space-y-3">
              {candidates.items.map((candidate) => (
                <li key={candidate.userId}>
                  <Card className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-base font-semibold">
                        {candidate.displayName}
                      </h3>
                      <Badge tone={BAND_TONE[scoreBand(candidate.score)]}>
                        Phù hợp {candidate.score}%
                      </Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {candidate.explanation}
                    </p>
                    {candidate.sharedInterests.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {candidate.sharedInterests.map((interest) => (
                          <Badge key={interest} tone="neutral">
                            {interest}
                          </Badge>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-start gap-3 border-t border-border/60 pt-3">
                      <form action={blockAction}>
                        <input
                          type="hidden"
                          name="userId"
                          value={candidate.userId}
                        />
                        <button
                          type="submit"
                          className="text-xs font-medium text-danger"
                        >
                          Chặn
                        </button>
                      </form>

                      <details className="w-full">
                        <summary className="cursor-pointer text-xs font-medium text-primary">
                          Báo cáo
                        </summary>
                        <form action={reportAction} className="mt-2 space-y-2">
                          <input
                            type="hidden"
                            name="userId"
                            value={candidate.userId}
                          />
                          <select
                            name="category"
                            required
                            aria-label="Lý do báo cáo"
                            className="w-full rounded-md border border-border bg-background p-2 text-xs"
                          >
                            {COMPANION_REPORT_CATEGORIES.map((category) => (
                              <option key={category} value={category}>
                                {REPORT_CATEGORY_LABELS[category]}
                              </option>
                            ))}
                          </select>
                          <textarea
                            name="detail"
                            required
                            rows={2}
                            maxLength={500}
                            aria-label="Chi tiết báo cáo"
                            placeholder="Điều gì đã xảy ra?"
                            className="w-full rounded-md border border-border bg-background p-2 text-xs"
                          />
                          <button
                            type="submit"
                            className="text-xs font-medium text-danger"
                          >
                            Gửi báo cáo
                          </button>
                        </form>
                      </details>
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="space-y-6">
          <Card className="space-y-3">
            <h2 className="font-display text-lg font-semibold">Tham gia</h2>
            <p className="text-xs text-muted-foreground">
              Mặc định bạn không xuất hiện trong danh sách của ai. Rời khỏi sẽ
              loại bạn khỏi kết quả ngay.
            </p>
            {state.optedIn ? (
              <form action={optOutAction}>
                <button
                  type="submit"
                  className="text-sm font-medium text-danger"
                >
                  Rời khỏi Travel Companions
                </button>
              </form>
            ) : (
              <form action={optInAction}>
                <button
                  type="submit"
                  className="text-sm font-medium text-primary"
                >
                  Tham gia Travel Companions
                </button>
              </form>
            )}
            {state.optedInAt !== null && (
              <p className="text-xs text-muted-foreground">
                Từ {formatDateTime(state.optedInAt)}
              </p>
            )}
          </Card>

          <Card className="space-y-3">
            <h2 className="font-display text-lg font-semibold">
              Đã chặn ({blocks.length})
            </h2>
            {blocks.length === 0 ? (
              <p className="text-xs text-muted-foreground">Bạn chưa chặn ai.</p>
            ) : (
              <ul className="space-y-2">
                {blocks.map((block) => (
                  <li
                    key={block.userId}
                    className="flex items-center justify-between gap-2 border-b border-border/50 pb-2 text-xs"
                  >
                    <span>{block.displayName}</span>
                    <form action={unblockAction}>
                      <input type="hidden" name="userId" value={block.userId} />
                      <button type="submit" className="text-primary">
                        Bỏ chặn
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="space-y-3">
            <h2 className="font-display text-lg font-semibold">
              Báo cáo của tôi ({reports.length})
            </h2>
            {reports.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Bạn chưa gửi báo cáo nào.
              </p>
            ) : (
              <ul className="space-y-2">
                {reports.map((report) => (
                  <li
                    key={report.id}
                    className="border-b border-border/50 pb-2 text-xs"
                  >
                    <p className="whitespace-pre-wrap">{report.detail}</p>
                    <p className="mt-1 text-muted-foreground">
                      {REPORT_CATEGORY_LABELS[report.category]} ·{" "}
                      {formatDateTime(report.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}

/** Travel Companions: opt-in, candidates, blocks and my reports. */
export default async function CompanionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fcompanions");
  }

  let content: CompanionsContentProps;

  try {
    const state = await getCompanionState(token);
    // A member who has not opted in has nothing to browse, and the API would
    // refuse the query: the page shows the opt-in card instead of an error.
    const candidates = state.optedIn
      ? await listCompanionCandidates(token)
      : null;
    const [blocks, reports] = await Promise.all([
      listCompanionBlocks(token),
      listMyCompanionReports(token),
    ]);

    content = { state, candidates, blocks, reports, query };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fcompanions");
    }

    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8">
        <Badge tone="danger">
          Không tải được Travel Companions. Vui lòng thử lại sau.
        </Badge>
      </div>
    );
  }

  return <CompanionsContent {...content} />;
}
