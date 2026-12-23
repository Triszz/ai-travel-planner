import Link from "next/link";
import { Suspense } from "react";

import { ThemeToggle } from "./theme-toggle";
import { UserMenu } from "./user-menu";

const NAV = [
  { href: "/places", label: "Khám phá" },
  { href: "/groups", label: "Nhóm" },
  { href: "/plan", label: "Lập lịch trình" },
  { href: "/posts", label: "Bài đăng" },
  { href: "/companions", label: "Bạn đồng hành" },
  { href: "/profile", label: "Sở thích" },
] as const;

/**
 * The site header.
 *
 * The account control reads the session cookie, so it sits behind its own
 * `<Suspense>` boundary: with Cache Components a request read outside a
 * boundary would hold the whole layout (and every page under it) back, while
 * inside one only that control streams in.
 *
 * Visually it is a thin editorial masthead: a serif wordmark, quiet nav links
 * that underline on hover instead of filling a pill, and the theme and account
 * controls on the right.
 */
export function AppHeader() {
  return (
    <header className="sticky top-0 z-10 border-b border-border/70 bg-background/85 backdrop-blur-md">
      {/*
        The row wraps on narrow screens: the wordmark and the controls share
        the first line and the nav takes a full line of its own below them
        (`order-last`). Without wrapping, the five nav links plus the controls
        are wider than a 390 px viewport and push the whole document sideways.
        Every destination stays visible; nothing is hidden behind a menu.
      */}
      <div className="mx-auto flex min-h-16 w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2">
        <Link href="/" className="group flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-full bg-primary text-sm text-primary-foreground"
          >
            ✈
          </span>
          <span className="font-display text-lg font-semibold tracking-tight">
            <span className="hidden sm:inline">AI Travel Planner</span>
            <span className="sm:hidden">ATP</span>
          </span>
        </Link>

        <nav
          aria-label="Điều hướng chính"
          className="order-last flex w-full flex-wrap items-center gap-1 sm:order-none sm:w-auto"
        >
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          <ThemeToggle />
          <Suspense fallback={<div aria-hidden="true" className="h-8 w-20" />}>
            <UserMenu />
          </Suspense>
        </div>
      </div>
    </header>
  );
}
