"use client";
import { useState } from "react";

import type { PostCommentView, PostView } from "../../lib/posts-api";
import { formatDateTime } from "../../lib/format";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { likeAction, commentAction } from "../../app/posts/actions";

/**
 * One post in the feed.
 *
 * `commentsOpen` is view state only: the comment list is loaded by the server
 * page after an action redirects back, so hiding it here never controls who
 * may read or write a comment.
 */
export function PostCard({
  post,
  canLike,
  canComment,
  comments = [],
}: {
  post: PostView;
  canLike: boolean;
  canComment: boolean;
  comments?: readonly PostCommentView[];
}) {
  const [commentsOpen, setCommentsOpen] = useState(false);

  return (
    <Card className="space-y-3" data-testid={`post-${post.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{post.authorDisplayName}</p>
          <p className="text-xs text-muted-foreground">
            {formatDateTime(post.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={post.kind === "PROMOTIONAL" ? "accent" : "neutral"}>
            {post.kind === "PROMOTIONAL" ? "Quảng cáo" : "Khoảnh khắc"}
          </Badge>
          {post.status !== null && (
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
          )}
        </div>
      </div>

      <p className="whitespace-pre-wrap text-sm leading-relaxed">{post.body}</p>

      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <span className="text-xs text-muted-foreground">
          {post.likeCount} lượt thích · {post.commentCount} bình luận
        </span>
        {(canLike || canComment) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setCommentsOpen((value) => !value)}
            aria-expanded={commentsOpen}
          >
            {commentsOpen ? "Ẩn bình luận" : "Xem bình luận"}
          </Button>
        )}
        {canLike && (
          <form action={likeAction}>
            <input type="hidden" name="postId" value={post.id} />
            <input type="hidden" name="liked" value={String(post.likedByMe)} />
            <Button type="submit" size="sm" variant="secondary">
              {post.likedByMe ? "Bỏ thích" : "Thích"}
            </Button>
          </form>
        )}
      </div>

      {commentsOpen && (
        <div className="space-y-3 border-t border-border/60 pt-3">
          {comments.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Chưa có bình luận nào.
            </p>
          ) : (
            <ul className="space-y-2">
              {comments.map((comment) => (
                <li
                  key={comment.id}
                  className="rounded-md bg-surface-muted p-2 text-xs"
                >
                  <span className="font-medium">
                    {comment.authorDisplayName}
                  </span>{" "}
                  {comment.body}
                </li>
              ))}
            </ul>
          )}
          {canComment && (
            <form action={commentAction} className="flex gap-2">
              <input type="hidden" name="postId" value={post.id} />
              <input
                name="body"
                maxLength={300}
                required
                placeholder="Viết bình luận…"
                aria-label="Nội dung bình luận"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
              />
              <Button type="submit" size="sm">
                Gửi
              </Button>
            </form>
          )}
        </div>
      )}
    </Card>
  );
}
