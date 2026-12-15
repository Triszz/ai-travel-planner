import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getAccessToken } from "../../../lib/session";
import { Card } from "../../../components/ui/card";
import { CreateGroupForm } from "../../../components/groups/create-group-form";
import { createGroupAction } from "../actions";

export const metadata: Metadata = {
  title: "Tạo nhóm",
};

/** Kept out of the static shell: the action reads the session cookie. */
export const instant = false;

export default async function NewGroupPage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fgroups%2Fnew");
  }

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Nhóm mới</p>
        <h1 className="display-title mt-2 text-3xl">Tạo nhóm</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Bạn sẽ là chủ nhóm. Mời người khác bằng link mời ở trang nhóm.
        </p>
      </header>

      <Card>
        <CreateGroupForm action={createGroupAction} />
      </Card>
    </div>
  );
}
