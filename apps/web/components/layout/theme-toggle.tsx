"use client";

import { cn } from "../../lib/cn";

/**
 * Switches between the light and the dark palette.
 *
 * The choice is stored in localStorage and applied by the inline script in the
 * root layout before the page paints, so a reload keeps the theme without a
 * flash of the wrong colours.
 *
 * Nothing here reads storage during render: which icon shows is decided by CSS
 * (the `dark:` variant on `data-theme`), so the server and the client produce
 * the same markup and hydration stays clean.
 */
export function ThemeToggle() {
  function toggle(): void {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";

    root.dataset.theme = next;

    try {
      localStorage.setItem("theme", next);
    } catch {
      // Storage can be refused (private mode); the theme still applies now.
    }
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Đổi giao diện sáng/tối"
      title="Đổi giao diện sáng/tối"
      className={cn(
        "grid size-8 place-items-center rounded-md text-muted-foreground",
        "hover:bg-surface-muted hover:text-foreground",
      )}
    >
      <SunIcon className="size-4 dark:hidden" />
      <MoonIcon className="hidden size-4 dark:block" />
    </button>
  );
}

function SunIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      className={className}
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
    </svg>
  );
}
