import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ApiError } from "../../../lib/api";
import { formatDateTime } from "../../../lib/format";
import { getAccessToken } from "../../../lib/session";
import { listMyPosts } from "../../../lib/posts-api";
import type { PostList } from "../../../lib/posts-api";
import { Badge } from "../../../components/ui/badge";

export const metadata: Metadata = { title: "Ưu đãi của tôi" };

export const instant = false;

function MyPromotionsContent({ list }: { list: PostList }) {
  const promotions = list.items.filter((post) => post.kind === "PROMOTIONAL");

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Doanh nghiệp</p>
        <h1 className="display-title mt-2 text-3xl">Ưu đãi của tôi</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Trạng thái phê duyệt do máy chủ lưu; ưu đãi chưa duyệt không xuất hiện
          trên bảng tin.
        </p>
        <Link
          href="/posts"
          className="mt-3 inline-block text-sm text-primary hover:underline"
        >
          Về bảng tin
        </Link>
      </header>

      {promotions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          Bạn chưa gửi ưu đãi nào.
        </p>
      ) : (
        <ul className="space-y-3">
          {promotions.map((post) => (
            <li
              key={post.id}
              className="rounded-lg border border-border bg-surface p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="whitespace-pre-wrap text-sm">{post.body}</p>
                <Badge
                  tone={
                    post.status === "APPROVED"
                      ? "success"
                      : post.status === "REJECTED"
                        ? "danger"
                        : "warning"
                  }
                >
                  {post.status === "APPROVED"
                    ? "Đã duyệt"
                    : post.status === "REJECTED"
                      ? "Từ chối"
                      : "Chờ duyệt"}
                </Badge>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {formatDateTime(post.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Business-only view of promotional-post approval state. */
export default async function MyPromotionsPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fposts%2Fmine");
  }

  let list: PostList;

  try {
    list = await listMyPosts(token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fposts%2Fmine");
    }

    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <Badge tone="danger">
          Không tải được ưu đãi. Vui lòng thử lại sau.
        </Badge>
      </div>
    );
  }

  return <MyPromotionsContent list={list} />;
}
