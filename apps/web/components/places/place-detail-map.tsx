import Link from "next/link";

import {
  layoutDetailMap,
  type DetailMapPlace,
} from "../../lib/place-detail-map";

/**
 * Location panel of the place detail page.
 *
 * No tile service or key is configured: the panel draws a coordinate grid and
 * a single pin from the place's real persisted latitude and longitude, then
 * links to OpenStreetMap for street-level context. A missing or impossible
 * coordinate produces a text state and no pin at all.
 */
export function PlaceDetailMap({ place }: { readonly place: DetailMapPlace }) {
  const layout = layoutDetailMap(place);

  return (
    <section aria-labelledby="vi-tri" className="mt-10">
      <h2 id="vi-tri" className="font-display text-xl font-semibold">
        Vị trí
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Toạ độ từ dữ liệu địa điểm. Bản đồ ô vuông chỉ để tham chiếu, không phải
        bản đồ đường phố.
      </p>

      <div className="mt-3 overflow-hidden rounded-lg border border-border bg-surface">
        <div className="border-b border-border/70 px-4 py-3">
          <p className="break-words font-medium">{place.name}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {place.district} · {place.address}
          </p>
        </div>

        {layout.status === "unavailable" ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            <p>Không hiển thị được bản đồ cho địa điểm này.</p>
            <p className="mt-1">{layout.reason}</p>
          </div>
        ) : (
          <PlaceDetailMapDrawing layout={layout} place={place} />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-4 py-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {place.lat}, {place.lon}
          </span>
          {layout.status === "ready" && (
            <a
              href={layout.osmUrl}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline decoration-primary/40 underline-offset-2"
            >
              Mở trong OpenStreetMap
            </a>
          )}
        </div>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        <Link href="/places" className="underline underline-offset-2">
          ← Về danh sách địa điểm
        </Link>
      </p>
    </section>
  );
}

function PlaceDetailMapDrawing({
  layout,
  place,
}: {
  readonly layout: Extract<
    import("../../lib/place-detail-map").DetailMapLayout,
    { status: "ready" }
  >;
  readonly place: DetailMapPlace;
}) {
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={`Vị trí của ${place.name} tại ${place.district}`}
      className="h-auto w-full bg-background"
    >
      <title>{`Vị trí của ${place.name}`}</title>
      <defs>
        <pattern
          id="place-detail-grid"
          width="48"
          height="48"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M 48 0 L 0 0 0 48"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.1"
            strokeWidth="1"
            className="text-foreground"
          />
        </pattern>
      </defs>
      <rect
        width={layout.width}
        height={layout.height}
        fill="url(#place-detail-grid)"
      />
      <circle cx={layout.x} cy={layout.y} r="16" className="fill-primary/15" />
      <circle
        cx={layout.x}
        cy={layout.y}
        r="7"
        className="fill-primary stroke-background"
        strokeWidth="2"
      />
      <text
        x={layout.x}
        y={layout.y - 24}
        textAnchor="middle"
        className="fill-foreground text-[13px] font-semibold"
      >
        {place.name}
      </text>
    </svg>
  );
}
