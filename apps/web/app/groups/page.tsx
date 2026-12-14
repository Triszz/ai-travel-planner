import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { loadActiveGroup } from "../../lib/active-group";
import { formatVnd } from "../../lib/format";
import { getAccessToken } from "../../lib/session";
import { Badge } from "../../components/ui/badge";
import { Card } from "../../components/ui/card";
import { EmptyState } from "../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Nhóm của bạn",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The caller's groups.
 *
 * The list comes from `GET /groups`, which filters on an active membership:
 * a group the user left is not here, and the browser cannot add one. The
 * selected group is resolved against that list, so a remembered id that is no
 * longer valid is shown as such instead of silently pointing elsewhere.
 */
export default async function GroupsPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fgroups");
  }

  const { groups, choice } = await loadActiveGroup(token);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Nhóm</p>
        <h1 className="display-title mt-2 text-3xl">Nhóm của bạn</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Một nhóm là nơi lịch trình được chia sẻ. Chọn nhóm đang dùng, hoặc tạo
          nhóm mới, hoặc tham gia bằng link mời.
        </p>
      </header>

      <div className="mb-6 flex flex-wrap gap-2">
        <Link
          href="/groups/new"
          className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-soft transition-colors hover:bg-primary-hover"
        >
          Tạo nhóm
        </Link>
        <Link
          href="/groups/join"
          className="inline-flex items-center justify-center rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-surface-muted"
        >
          Tham gia bằng link mời
        </Link>
      </div>

      {choice.status === "stale" && (
        <div className="mb-4 rounded-md border border-warning/40 bg-warning/8 px-4 py-3 text-sm text-warning">
          Nhóm đang chọn không còn trong danh sách của bạn (có thể bạn đã rời
          nhóm hoặc nhóm đã bị xoá). Hãy chọn lại một nhóm.
        </div>
      )}

      {groups.length === 0 ? (
        <EmptyState
          title="Bạn chưa ở trong nhóm nào"
          description="Tạo một nhóm để bắt đầu, hoặc tham gia nhóm của người khác bằng link mời."
          headingLevel={2}
          action={
            <Link
              href="/groups/new"
              className="text-sm font-medium text-primary underline"
            >
              Tạo nhóm đầu tiên
            </Link>
          }
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {groups.map((group) => {
            const active =
              choice.status === "selected" && choice.group.id === group.id;

            return (
              <li key={group.id}>
                <Card>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="font-display text-lg font-medium">
                      <Link
                        href={`/groups/${group.id}`}
                        className="hover:underline"
                      >
                        {group.name}
                      </Link>
                    </h2>
                    <div className="flex items-center gap-2">
                      <Badge
                        tone={
                          group.memberRole === "owner" ? "success" : "neutral"
                        }
                      >
                        {group.memberRole === "owner"
                          ? "Chủ nhóm"
                          : "Thành viên"}
                      </Badge>
                      {active && <Badge tone="success">Đang chọn</Badge>}
                    </div>
                  </div>
                  <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
                    <div>
                      <dt className="inline">Ngân sách nhóm: </dt>
                      <dd className="inline font-medium text-foreground tabular-nums">
                        {formatVnd(group.totalBudgetVnd)}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline">Mức chi của bạn: </dt>
                      <dd className="inline font-medium text-foreground tabular-nums">
                        {group.spendingCapVnd === null
                          ? "chưa đặt"
                          : formatVnd(group.spendingCapVnd)}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline">Thành viên: </dt>
                      <dd className="inline font-medium text-foreground tabular-nums">
                        {group.activeMemberCount}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-sm">
                    <Link href={`/groups/${group.id}`} className="underline">
                      Xem nhóm
                    </Link>
                  </p>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
