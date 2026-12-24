import Link from "next/link";
import type { Metadata } from "next";

import { PlaceImage } from "../components/travel/place-image";
import { Button } from "../components/ui/button";

export const metadata: Metadata = {
  title: "Khám phá & lập lịch trình TP.HCM",
};

const CATEGORIES = [
  { category: "museum", label: "Bảo tàng" },
  { category: "street_food", label: "Ăn vặt" },
  { category: "park_nature", label: "Công viên" },
  { category: "cafe", label: "Cà phê" },
] as const;

/**
 * The landing page.
 *
 * It is a travel page first: an editorial hero, then the two things a visitor
 * can do, then a teaser of the catalogue. Every illustration is drawn by the
 * UI itself (no photo API exists yet), so the page needs no network.
 */
export default function Home() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4">
      {/* Hero */}
      <section className="grid items-center gap-10 py-12 lg:grid-cols-[1.05fr_0.95fr] lg:py-20">
        <div>
          <p className="eyebrow">TP. Hồ Chí Minh</p>
          <h1 className="display-title mt-4 text-4xl sm:text-5xl lg:text-6xl">
            Khám phá thành phố,
            <span className="block text-primary">
              để AI xếp lịch trình cho bạn
            </span>
          </h1>
          <p className="mt-5 max-w-prose text-base leading-relaxed text-muted-foreground">
            Tìm địa điểm theo loại, quận, giờ mở cửa và mức giá. Rồi nhờ agent
            gợi ý điểm dừng, xem lại và chia sẻ lịch trình cho cả nhóm.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/plan">
              <Button size="lg">Lập lịch trình</Button>
            </Link>
            <Link href="/places">
              <Button variant="secondary" size="lg">
                Khám phá địa điểm
              </Button>
            </Link>
          </div>
        </div>

        {/* The illustration sits in a stacked frame, like a magazine plate. */}
        <div className="relative">
          <div
            aria-hidden="true"
            className="absolute -inset-3 -z-10 rounded-xl bg-surface-muted/70"
          />
          <PlaceImage
            category="landmark"
            categoryLabel="Địa danh"
            name="TP.HCM"
            size="hero"
            className="rounded-lg shadow-lifted"
          />
        </div>
      </section>

      {/* Two entry points */}
      <section className="grid gap-4 border-t border-border/70 py-10 sm:grid-cols-2">
        <Entry
          href="/plan"
          title="Lập lịch trình"
          description="Nhờ agent gợi ý điểm dừng, xem lại và lưu lịch trình cho cả nhóm."
          cta="Bắt đầu"
        />
        <Entry
          href="/places"
          title="Tìm địa điểm"
          description="Lọc theo loại địa điểm, quận, giờ mở cửa và mức giá."
          cta="Mở trang tìm kiếm"
        />
        <Entry
          href="/posts"
          title="Bài đăng"
          description="Xem khoảnh khắc, ưu đãi đã duyệt, thích và bình luận."
          cta="Mở bảng tin"
        />
      </section>

      {/* Category teaser */}
      <section className="pb-12">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="font-display text-xl font-semibold">
            Bạn có thể tìm theo
          </h2>
          <Link
            href="/places"
            className="text-sm text-muted-foreground hover:text-foreground hover:underline"
          >
            Xem tất cả
          </Link>
        </div>

        <ul className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {CATEGORIES.map((entry) => (
            <li key={entry.category}>
              <Link
                href={`/places?category=${entry.category}`}
                className="group block"
              >
                <PlaceImage
                  category={entry.category}
                  categoryLabel={entry.label}
                  name={entry.label}
                  size="card"
                  className="transition-shadow duration-200 group-hover:shadow-lifted"
                />
                <span className="mt-2.5 block text-sm font-medium group-hover:text-primary">
                  {entry.label}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** A quiet panel for one of the two things a visitor can do. */
function Entry({
  href,
  title,
  description,
  cta,
}: {
  href: string;
  title: string;
  description: string;
  cta: string;
}) {
  return (
    <div className="group rounded-lg border border-border bg-surface/70 p-6 transition-colors hover:border-primary/30 hover:bg-surface">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      <Link
        href={href}
        className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
      >
        {cta}
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}
