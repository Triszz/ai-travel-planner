import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  ApiError,
  getGroup,
  listGroupPublications,
  listGroups,
} from "../../../lib/api";
import {
  formatClock,
  formatDate,
  formatDateTime,
  formatVnd,
} from "../../../lib/format";
import { getAccessToken } from "../../../lib/session";
import { Badge } from "../../../components/ui/badge";
import { Card } from "../../../components/ui/card";
import { EmptyState } from "../../../components/ui/state-message";
import {
  CapForm,
  InvitePanel,
} from "../../../components/groups/group-controls";
import { createInviteAction, setCapAction } from "../actions";

export const metadata: Metadata = {
  title: "Nhóm",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * One group: its members, its budget, and the caller's own controls.
 *
 * Only active members can read it: the API answers a non-member with the
 * uniform 404, so this page cannot reveal that a group exists. The caller's own
 * member row is found by comparing the members with the caller's token-derived
 * identity, which comes from the API's answer itself, not from the URL.
 */
export default async function GroupPage({
  params,
}: {
  params: Promise<{ groupId: string }>;
}) {
  const { groupId } = await params;
  const token = await getAccessToken();

  if (token === null) {
    redirect(`/login?next=${encodeURIComponent(`/groups/${groupId}`)}`);
  }

  let group: Awaited<ReturnType<typeof getGroup>>;
  let publications: Awaited<ReturnType<typeof listGroupPublications>>;

  try {
    [group, publications] = await Promise.all([
      getGroup(token, groupId),
      listGroupPublications(token, groupId),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }

    throw error;
  }

  // The caller's own row. `GET /groups/:id` does not name the caller, so the
  // page uses the one thing it knows for certain: the API's own list of the
  // caller's groups.
  const me = await getCallerMembership(token, groupId);

  const activeMembers = group.members.filter(
    (member) => member.status === "active",
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <nav className="mb-4 text-sm">
        <Link href="/groups" className="underline">
          ← Nhóm của bạn
        </Link>
      </nav>

      <header className="border-b border-border/70 pb-5">
        <h1 className="display-title text-3xl">{group.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {activeMembers.length} thành viên đang hoạt động
        </p>
      </header>

      <Card className="mt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-lg font-medium">Ngân sách nhóm</h2>
          <span className="text-xs text-muted-foreground">
            Tổng tiền cả nhóm
          </span>
        </div>
        <p className="mt-1 font-display text-2xl tabular-nums">
          {formatVnd(group.totalBudgetVnd)}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Đây là hạn mức của cả nhóm cho một lịch trình, khác với mức chi riêng
          của từng thành viên bên dưới.
        </p>
      </Card>

      <Card className="mt-4">
        <h2 className="font-display text-lg font-medium">Thành viên</h2>
        <ul className="mt-3 flex flex-col divide-y divide-border/70 text-sm">
          {group.members.map((member) => (
            <li
              key={member.userId}
              className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
            >
              <span className="flex items-center gap-2">
                <span
                  className={
                    member.status === "active"
                      ? "font-medium"
                      : "text-muted-foreground line-through"
                  }
                >
                  {member.displayName}
                </span>
                {member.userId === me?.userId && (
                  <Badge tone="accent">Bạn</Badge>
                )}
                {member.status !== "active" && (
                  <Badge tone="warning">đã rời nhóm</Badge>
                )}
              </span>
              <span className="flex items-center gap-3 text-xs text-muted-foreground">
                <span>
                  {member.role === "owner" ? "Chủ nhóm" : "Thành viên"}
                </span>
                <span className="tabular-nums">
                  mức chi:{" "}
                  {member.spendingCapVnd === null
                    ? "chưa đặt"
                    : formatVnd(member.spendingCapVnd)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </Card>

      {me !== null && (
        <Card className="mt-4">
          <h2 className="font-display text-lg font-medium">Mức chi của bạn</h2>
          <p className="mt-1 mb-3 text-xs text-muted-foreground">
            Chỉ bạn đặt được mức này, kể cả chủ nhóm cũng không sửa được thay
            bạn.
          </p>
          <CapForm
            action={setCapAction}
            groupId={group.id}
            userId={me.userId}
            currentCap={me.spendingCapVnd}
          />
        </Card>
      )}

      <Card className="mt-4">
        <h2 className="font-display text-lg font-medium">Mời thành viên</h2>
        <p className="mt-1 mb-3 text-xs text-muted-foreground">
          {me?.memberRole === "owner"
            ? "Gửi mã mời cho người bạn muốn thêm. Mã dùng được nhiều người, tới khi hết hạn."
            : "Chỉ chủ nhóm tạo được link mời."}
        </p>
        {me?.memberRole === "owner" && (
          <InvitePanel action={createInviteAction} groupId={group.id} />
        )}
      </Card>

      <section className="mt-8">
        <h2 className="font-display text-lg font-medium">Lịch trình đã lưu</h2>

        {publications.items.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="Nhóm chưa có lịch trình nào"
              description="Lịch trình sẽ xuất hiện ở đây sau khi một thành viên bấm Lưu."
              headingLevel={3}
              action={
                <Link
                  href="/plan"
                  className="text-sm font-medium text-primary underline"
                >
                  Lập lịch trình
                </Link>
              }
            />
          </div>
        ) : (
          <ul className="mt-3 flex flex-col gap-3">
            {publications.items.map((publication) => (
              <li key={publication.publicationId}>
                <Card>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium">
                      Bản #{publication.planRevision}
                    </span>
                    <time
                      dateTime={publication.publishedAt}
                      className="text-xs text-muted-foreground"
                    >
                      {formatDateTime(publication.publishedAt)}
                    </time>
                  </div>

                  {publication.schedule === null ? (
                    <p className="mt-2 text-sm text-muted-foreground">
                      Lịch trình không đọc được.
                    </p>
                  ) : (
                    <ul className="mt-2 flex flex-col gap-2 text-sm">
                      {publication.schedule.days.map((day) => (
                        <li key={day.date}>
                          <p className="font-medium">{formatDate(day.date)}</p>
                          <ol className="ml-4 list-decimal text-muted-foreground">
                            {day.stops.map((stop) => (
                              <li key={`${stop.placeId}-${stop.startAt}`}>
                                {stop.placeId} · {formatClock(stop.startAt)}–
                                {formatClock(stop.endAt)}
                              </li>
                            ))}
                          </ol>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-6 text-sm">
        <Link href="/plan" className="underline">
          Lập lịch trình mới
        </Link>
      </p>
    </div>
  );
}

/**
 * The caller's own member row of this group, or `null`.
 *
 * It is read from `GET /groups`, which the API answers from the session: the
 * page never guesses an identity from the URL, and it does not need the token's
 * contents for it.
 */
async function getCallerMembership(token: string, groupId: string) {
  try {
    const groups = await listGroups(token);

    return groups.find((group) => group.id === groupId) ?? null;
  } catch {
    return null;
  }
}
