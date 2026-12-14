import Link from "next/link";

import { getAccessToken } from "../../lib/session";
import { signOut } from "../../app/auth-actions";

/**
 * The account control of the header.
 *
 * The app has no profile endpoint yet, so it cannot show a name or an avatar;
 * it shows the one thing it knows and can act on: whether there is a session,
 * and the way out of it.
 */
export async function UserMenu() {
  const token = await getAccessToken();

  if (token === null) {
    return (
      <Link
        href="/login"
        className="rounded-md border border-border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-surface-muted"
      >
        Đăng nhập
      </Link>
    );
  }

  return (
    <form action={signOut}>
      <button
        type="submit"
        className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground"
      >
        Đăng xuất
      </button>
    </form>
  );
}
