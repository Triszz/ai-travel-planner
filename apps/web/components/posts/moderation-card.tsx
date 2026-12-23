"use client";
import { useState } from "react";

import type { PostView } from "../../lib/posts-api";
import { formatDateTime } from "../../lib/format";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { decideAction } from "../../app/posts/actions";

/** The admin-only moderation queue row. */
export function ModerationCard({ post }: { post: PostView }) {
  const [status, setStatus] = useState<"APPROVED" | "REJECTED">("APPROVED");

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{post.body}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {post.authorDisplayName} · {formatDateTime(post.createdAt)}
          </p>
        </div>
        <Badge tone="warning">Chờ duyệt</Badge>
      </div>
      <form action={decideAction} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="postId" value={post.id} />
        <select
          name="status"
          value={status}
          onChange={(event) =>
            setStatus(
              event.target.value === "REJECTED" ? "REJECTED" : "APPROVED",
            )
          }
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
          aria-label="Quyết định duyệt"
        >
          <option value="APPROVED">Duyệt</option>
          <option value="REJECTED">Từ chối</option>
        </select>
        <input type="hidden" name="decision" value={status} />
        <Button type="submit" size="sm">
          Lưu quyết định
        </Button>
      </form>
    </Card>
  );
}
