import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ApiError } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import {
  getViewerCapabilities,
  listComments,
  listMyPosts,
  listPendingPosts,
  listPosts,
} from "../../lib/posts-api";
import type {
  PostCommentView,
  PostList,
  ViewerCapabilities,
} from "../../lib/posts-api";
import { getAccessToken } from "../../lib/session";
import { Badge } from "../../components/ui/badge";
import { Card } from "../../components/ui/card";
import { EmptyState } from "../../components/ui/state-message";
import { PostCard } from "../../components/posts/post-card";
import { ModerationCard } from "../../components/posts/moderation-card";
import { createMomentAction, createPromotionAction } from "./actions";

export const metadata: Metadata = { title: "Bài đăng" };

/** This page reads the http-only session cookie. */
export const instant = false;

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Từ chối",
  VISIBLE: "Hiện",
};

interface PostsContentProps {
  capabilities: ViewerCapabilities;
  feed: PostList;
  mine: PostList;
  pending: PostList | null;
  comments: readonly (readonly PostCommentView[])[];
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

/** The rendered content. Kept outside the page's try/catch for data loads. */
function PostsContent({
  capabilities,
  feed,
  mine,
  pending,
  comments,
  query,
}: PostsContentProps) {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8">
      <header className="border-b border-border/70 pb-5">
        <p className="eyebrow">Cộng đồng</p>
        <h1 className="display-title mt-2 text-3xl">Bài đăng</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Khoảnh khắc từ thành viên và ưu đãi được duyệt từ doanh nghiệp.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Flag
            query={query}
            name="created"
            message="Đã đăng khoảnh khắc."
            tone="success"
          />
          <Flag
            query={query}
            name="submitted"
            message="Đã gửi ưu đãi chờ duyệt."
            tone="warning"
          />
          <Flag
            query={query}
            name="updated"
            message="Đã cập nhật lượt thích."
            tone="success"
          />
          <Flag
            query={query}
            name="commented"
            message="Đã thêm bình luận."
            tone="success"
          />
          <Flag
            query={query}
            name="decided"
            message="Đã lưu quyết định."
            tone="success"
          />
          {query.error !== undefined && (
            <Badge tone="danger">
              Không thực hiện được. Kiểm tra nội dung hoặc quyền của bạn.
            </Badge>
          )}
          <Badge tone="neutral">
            {capabilities.admin
              ? "Quản trị viên"
              : capabilities.business
                ? "Tài khoản doanh nghiệp"
                : "Thành viên"}
          </Badge>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <section aria-labelledby="feed-heading" className="space-y-4">
          <h2 id="feed-heading" className="font-display text-xl font-semibold">
            Bảng tin
          </h2>
          {feed.items.length === 0 ? (
            <EmptyState
              headingLevel={2}
              description="Chưa có bài đăng nào. Hãy đăng khoảnh khắc đầu tiên."
            />
          ) : (
            feed.items.map((post, index) => (
              <PostCard
                key={post.id}
                post={post}
                canLike={capabilities.member}
                canComment={capabilities.member}
                comments={comments[index]}
              />
            ))
          )}
        </section>

        <aside className="space-y-6">
          {capabilities.member && (
            <Card className="space-y-3">
              <h2 className="font-display text-lg font-semibold">
                Đăng khoảnh khắc
              </h2>
              <form action={createMomentAction} className="space-y-3">
                <textarea
                  name="body"
                  maxLength={500}
                  required
                  rows={4}
                  aria-label="Nội dung khoảnh khắc"
                  placeholder="Bạn thấy gì hôm nay?"
                  className="w-full rounded-md border border-border bg-background p-3 text-sm"
                />
                <button
                  type="submit"
                  className="text-sm font-medium text-primary"
                >
                  Đăng bài
                </button>
              </form>
            </Card>
          )}

          {capabilities.business && (
            <Card className="space-y-3">
              <h2 className="font-display text-lg font-semibold">
                Đăng ưu đãi
              </h2>
              <p className="text-xs text-muted-foreground">
                Ưu đãi chỉ xuất hiện trên bảng tin sau khi quản trị viên duyệt.
              </p>
              <form action={createPromotionAction} className="space-y-3">
                <textarea
                  name="body"
                  maxLength={500}
                  required
                  rows={4}
                  aria-label="Nội dung ưu đãi"
                  placeholder="Giảm giá, mở cửa."
                  className="w-full rounded-md border border-border bg-background p-3 text-sm"
                />
                <button
                  type="submit"
                  className="text-sm font-medium text-primary"
                >
                  Gửi duyệt
                </button>
              </form>
            </Card>
          )}

          {capabilities.admin && pending !== null && (
            <Card className="space-y-3">
              <h2 className="font-display text-lg font-semibold">
                Chờ duyệt ({pending.total})
              </h2>
              {pending.items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Không có ưu đãi nào chờ duyệt.
                </p>
              ) : (
                <div className="space-y-3">
                  {pending.items.map((post) => (
                    <ModerationCard key={post.id} post={post} />
                  ))}
                </div>
              )}
            </Card>
          )}

          <Card className="space-y-3">
            <h2 className="font-display text-lg font-semibold">Bài của tôi</h2>
            {mine.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Bạn chưa đăng bài nào.
              </p>
            ) : (
              <ul className="space-y-2">
                {mine.items.map((post) => (
                  <li
                    key={post.id}
                    className="border-b border-border/50 pb-2 text-xs"
                  >
                    <p className="whitespace-pre-wrap">{post.body}</p>
                    <p className="mt-1 text-muted-foreground">
                      {formatDateTime(post.createdAt)}
                      {post.status !== null &&
                        ` · ${STATUS_LABEL[post.status] ?? post.status}`}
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

/** The shared feed, with role-gated forms and the admin moderation queue. */
export default async function PostsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fposts");
  }

  let content: PostsContentProps;

  try {
    const [capabilities, feed, mine] = await Promise.all([
      getViewerCapabilities(token),
      listPosts(token),
      listMyPosts(token),
    ]);
    const pending = capabilities.admin ? await listPendingPosts(token) : null;
    const comments = await Promise.all(
      feed.items.map(async (post) => {
        try {
          return (await listComments(token, post.id)).items;
        } catch {
          return [];
        }
      }),
    );

    content = { capabilities, feed, mine, pending, comments, query };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fposts");
    }

    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8">
        <Badge tone="danger">
          Không tải được bảng tin. Vui lòng thử lại sau.
        </Badge>
      </div>
    );
  }

  return <PostsContent {...content} />;
}
