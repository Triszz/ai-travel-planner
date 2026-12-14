import { cn } from "../../lib/cn";

/*
 * A place picture without a picture API.
 *
 * The place dataset carries image files, but the API does not return them and
 * the image files are not in this repository, so the UI cannot show a real
 * photo yet. Each category gets its own muted gradient and line-art glyph
 * instead: no network request, no dependency, and no attribution, because
 * nothing here is a photo by anyone else.
 *
 * When the API exposes images, only this component changes: it takes a `src`
 * prop and renders an `<img>` instead of the placeholder. The props, the sizes
 * and the accessible label stay as they are, so no caller has to change.
 */

type CategoryArt = {
  /** Two gradient stops, low-saturation, in the editorial palette. */
  readonly from: string;
  readonly to: string;
  /** A simple line-art path, drawn in a 24x24 box. */
  readonly glyph: string;
};

/*
 * The colours are deliberately desaturated and close in value: they read as
 * tinted paper rather than as a set of unrelated brand colours. Warm earth for
 * food and culture, cool green for nature, deep slate for night.
 */
const ART: Record<string, CategoryArt> = {
  museum: {
    from: "#2f5d54",
    to: "#1b3a35",
    glyph: "M3 10 12 4l9 6M5 10v9h14v-9M9 19v-5h6v5",
  },
  landmark: {
    from: "#8a6a45",
    to: "#4a3a28",
    glyph: "M4 21h16M6 21V9l6-5 6 5v12M10 21v-6h4v6",
  },
  religious_site: {
    from: "#6b5a83",
    to: "#3a3050",
    glyph: "M12 3c2 3 4 4 4 7a4 4 0 0 1-8 0c0-3 2-4 4-7ZM4 21h16M6 21v-7h12v7",
  },
  park_nature: {
    from: "#4a6f4f",
    to: "#263f2b",
    glyph: "M12 3 6 12h4l-4 7h12l-4-7h4L12 3ZM12 19v3",
  },
  cafe: {
    from: "#7a5f42",
    to: "#453425",
    glyph:
      "M4 8h12v7a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8ZM16 9h2a2 2 0 0 1 0 4h-2M7 3v3M11 3v3",
  },
  restaurant: {
    from: "#8a5049",
    to: "#4c2a27",
    glyph: "M6 3v7a2 2 0 0 0 4 0V3M8 10v11M16 3c-1.5 1-2 2.5-2 5s.5 3.5 2 4v9",
  },
  street_food: {
    from: "#93643f",
    to: "#4f3524",
    glyph: "M3 12h18a9 9 0 0 1-18 0ZM12 6c0-2 2-2 2-4M8 6c0-2 2-2 2-4",
  },
  market: {
    from: "#46707a",
    to: "#274450",
    glyph: "M3 9 5 4h14l2 5M4 9v11h16V9M9 20v-6h6v6",
  },
  shopping_mall: {
    from: "#5a5b7d",
    to: "#31324a",
    glyph: "M5 8h14l-1 13H6L5 8ZM9 8V6a3 3 0 0 1 6 0v2",
  },
  entertainment: {
    from: "#8a5468",
    to: "#4a2b38",
    glyph: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM10 8l6 4-6 4V8Z",
  },
  art_culture: {
    from: "#71608a",
    to: "#3b3350",
    glyph:
      "M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a3 3 0 0 0 3-3 9 9 0 0 0-8-11ZM7 10h.01M10 7h.01M15 8h.01",
  },
  nightlife: {
    from: "#3d4657",
    to: "#1c2129",
    glyph: "M5 4h14l-7 8v7M8 21h8M5 4l14 0",
  },
};

const FALLBACK: CategoryArt = {
  from: "#4a6b63",
  to: "#26332f",
  glyph: "M12 21s-7-6.5-7-11a7 7 0 1 1 14 0c0 4.5-7 11-7 11ZM12 7v4M10 9h4",
};

/**
 * The picture area of a place.
 *
 * `size` only changes the height and how prominent the drawing is; the aspect
 * ratio stays 16:9 so a grid of cards lines up. The place name is exposed to
 * assistive technology, the drawing itself is decorative.
 */
export function PlaceImage({
  category,
  categoryLabel,
  name,
  size = "card",
  className,
}: {
  category: string;
  /** The Vietnamese category, shown in the corner. */
  categoryLabel?: string;
  /** The place name, used as the accessible label. */
  name: string;
  size?: "card" | "hero" | "thumb";
  className?: string;
}) {
  const art = ART[category] ?? FALLBACK;

  const heights = {
    card: "h-40",
    hero: "h-64 sm:h-80",
    thumb: "h-16 w-16",
  } as const;

  /*
   * The glyph is a watermark, not an icon: it is large, anchored to the lower
   * right, and clipped by the frame, so it reads as texture. The hero gets a
   * bigger one because it has the room.
   */
  const glyphSize = {
    card: "size-20 -right-3 -bottom-4",
    hero: "size-32 sm:size-44 -right-4 -bottom-8",
    thumb: "inset-3 size-10",
  } as const;

  return (
    <div
      role="img"
      aria-label={`Hình minh hoạ cho ${name}`}
      className={cn(
        "relative flex items-end overflow-hidden rounded-md",
        heights[size],
        size === "thumb" && "shrink-0 rounded-full",
        className,
      )}
      style={{
        background: `linear-gradient(150deg, ${art.from} 0%, ${art.to} 100%)`,
      }}
    >
      {/* A soft light source in the corner, so the flat gradient has depth. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(70% 60% at 15% 0%, rgb(255 255 255 / 0.16), transparent 70%)",
        }}
      />
      {/* A fine vignette at the bottom edge, so the label always has contrast. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/25 to-transparent"
      />

      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={size === "hero" ? 0.8 : 1}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn("absolute text-white/20", glyphSize[size])}
      >
        <path d={art.glyph} />
      </svg>

      {size !== "thumb" && categoryLabel !== undefined && (
        <span
          className={cn(
            "relative m-3 rounded-full border border-white/15 bg-black/20 px-2.5 py-1",
            "text-[0.6875rem] font-medium tracking-wide text-white/90 backdrop-blur-sm",
          )}
        >
          {categoryLabel}
        </span>
      )}
    </div>
  );
}
