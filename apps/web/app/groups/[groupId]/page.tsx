import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ApiError, getGroup, listGroupPublications } from "../../../lib/api";
import {
  formatClock,
  formatDate,
  formatDateTime,
  formatVnd,
} from "../../../lib/format";
import { getAccessToken } from "../../../lib/session";
import { Card } from "../../../components/ui/card";
import { EmptyState } from "../../../components/ui/state-message";

export const metadata: Metadata = {
  title: "Lịch trình của nhóm",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The group's saved schedules.
 *
 * Only active members can read them: the API answers a non-member with 404,
 * so this page cannot reveal that a group exists.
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

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-semibold">{group.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {group.members.length} thành viên · ngân sách nhóm{" "}
        {formatVnd(group.totalBudgetVnd)}
      </p>

      <section className="mt-6">
        <h2 className="text-lg font-medium">Lịch trình đã lưu</h2>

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
