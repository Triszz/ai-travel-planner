import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ApiError, getProfile } from "../../lib/api";
import { InterestsForm } from "../../components/profile/interests-form";
import { getAccessToken } from "../../lib/session";
import { saveInterestsAction } from "./actions";

export const metadata: Metadata = {
  title: "Sở thích của tôi",
};

/** Kept out of the static shell: it reads the session cookie. */
export const instant = false;

/**
 * The member's own interest profile.
 *
 * The page reads the profile with the token from the http-only cookie, so the
 * server renders the saved state and the form starts from the stored value,
 * not from an empty default that would silently clear it on save.
 */
export default async function ProfilePage() {
  const token = await getAccessToken();

  if (token === null) {
    redirect("/login?next=%2Fprofile");
  }

  let interests: readonly string[];

  try {
    interests = (await getProfile(token)).interests;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect("/login?next=%2Fprofile");
    }

    throw error;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 border-b border-border/70 pb-5">
        <p className="eyebrow">Tài khoản</p>
        <h1 className="display-title mt-2 text-3xl">Sở thích của tôi</h1>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
          Chọn những điều bạn thích khi đi du lịch (tối đa 8). Trợ lý dùng chúng
          để gợi ý địa điểm phù hợp. Hồ sơ của bạn không chứa tên hay email, chỉ
          có sở thích.
        </p>
      </header>
      <InterestsForm action={saveInterestsAction} selected={interests} />
    </div>
  );
}
