import Link from "next/link";

/**
 * The site footer.
 *
 * It credits the data sources (required by their licences) and nothing else:
 * the illustrations the UI draws itself are not attributed, because they are
 * not someone else's work.
 */
export function AppFooter() {
  const commit = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || null;
  return (
    <footer className="mt-16 border-t border-border/70 py-10 text-xs text-muted-foreground">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 sm:flex-row sm:items-baseline sm:justify-between">
        <p className="max-w-xl leading-relaxed">
          Dữ liệu địa điểm: ©{" "}
          <a
            href="https://www.openstreetmap.org/copyright"
            className="underline decoration-border underline-offset-2 hover:text-foreground"
            rel="noreferrer"
            target="_blank"
          >
            OpenStreetMap
          </a>{" "}
          contributors (ODbL). Thời tiết:{" "}
          <a
            href="https://open-meteo.com/"
            className="underline decoration-border underline-offset-2 hover:text-foreground"
            rel="noreferrer"
            target="_blank"
          >
            Open-Meteo
          </a>{" "}
          (CC BY 4.0).
        </p>
        <p className="flex gap-4">
          <Link
            href="/places"
            className="hover:text-foreground hover:underline"
          >
            Khám phá địa điểm
          </Link>
          <Link href="/plan" className="hover:text-foreground hover:underline">
            Lập lịch trình
          </Link>
          {commit && (
            <span title={`Build commit: ${commit}`}>
              Build {commit.slice(0, 7)}
            </span>
          )}
        </p>
      </div>
    </footer>
  );
}
