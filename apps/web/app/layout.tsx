import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Playfair_Display } from "next/font/google";

import { AppShell } from "../components/layout/app-shell";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/**
 * The display face of headings.
 *
 * A serif for the editorial voice, paired with Geist for body copy. It comes
 * through `next/font` like the Geist faces already in use, so nothing is added
 * to `package.json`, it is self-hosted at build time, and `vietnamese` is
 * requested explicitly so the diacritics render in the right glyphs.
 */
const playfair = Playfair_Display({
  variable: "--font-playfair",
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: {
    default: "AI Travel Planner",
    template: "%s — AI Travel Planner",
  },
  description:
    "Khám phá địa điểm và lập lịch trình tham quan TP.HCM bằng AI, từ dữ liệu địa điểm chung của nhóm.",
  applicationName: "AI Travel Planner",
  openGraph: {
    title: "AI Travel Planner",
    description:
      "Khám phá địa điểm và lập lịch trình tham quan TP.HCM bằng AI.",
    locale: "vi_VN",
    type: "website",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f1e8" },
    { media: "(prefers-color-scheme: dark)", color: "#101715" },
  ],
};

/**
 * Applies the saved theme before the page paints.
 *
 * The palette follows the OS by default, and the header toggle overrides it by
 * setting `data-theme` on <html>. Reading that choice must happen before the
 * first paint, or a reload in dark mode would flash the light palette, so this
 * small script runs synchronously at the top of <body>. It always sets the
 * attribute (stored choice, else the OS preference) so the CSS has a single,
 * predictable source.
 */
const THEME_SCRIPT = `
try {
  var stored = localStorage.getItem("theme");
  var dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme =
    stored === "dark" || stored === "light" ? stored : dark ? "dark" : "light";
} catch (e) {}
`;

/**
 * `suppressHydrationWarning` is needed on <html>: the theme script sets
 * `data-theme` before React hydrates, so the DOM intentionally differs from the
 * server HTML on that one attribute. React would otherwise report a hydration
 * mismatch and leave the attribute alone. The flag is scoped to this element
 * and covers attributes only, not its children.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="vi"
      className={`${geistSans.variable} ${geistMono.variable} ${playfair.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full">
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
