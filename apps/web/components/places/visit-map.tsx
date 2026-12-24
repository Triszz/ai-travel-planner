import Link from "next/link";

import { formatCoordinate, layoutVisitMap } from "../../lib/visit-map";
import type { VisitMapPointView } from "../../lib/api";

/**
 * The map of visited places, drawn as SVG from real coordinates.
 *
 * There is no map library in this repository and no tile service configured,
 * so this is not a decorative picture: every pin is placed from the latitude
 * and longitude the dataset recorded for a place the member actually checked
 * in at. A place without usable coordinates is listed under the map instead of
 * being drawn somewhere it is not.
 *
 * Each pin links to the place detail page, and its accessible name is the
 * place's own name, so the map is navigable without a pointer.
 */
export function VisitMap({ points }: { points: readonly VisitMapPointView[] }) {
  const layout = layoutVisitMap(points);
  const viewport = { width: 720, height: 420, padding: 28 };

  if (layout.markers.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-surface p-6">
        <p className="text-sm text-muted-foreground">
          {points.length === 0
            ? "Chưa có chuyến đi nào để vẽ. Hãy check-in ở một địa điểm trước."
            : "Các địa điểm đã đến hiện không có toạ độ hợp lệ nên không vẽ được."}
        </p>
        {layout.skipped.length > 0 && <SkippedList skipped={layout.skipped} />}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <svg
        viewBox={`0 0 ${viewport.width} ${viewport.height}`}
        role="img"
        aria-label={`Bản đồ ${layout.markers.length} điểm đã đến`}
        className="h-auto w-full rounded-md bg-background"
      >
        <title>Các địa điểm bạn đã check-in</title>
        {/*
          A plain grid instead of a base map: no tile source is configured, and
          drawing invented coastlines or streets would be worse than none.
        */}
        <defs>
          <pattern
            id="visit-grid"
            width="40"
            height="40"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.08"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect
          width={viewport.width}
          height={viewport.height}
          fill="url(#visit-grid)"
          className="text-foreground"
        />

        {layout.markers.map((marker) => {
          const single = marker.places.length === 1;
          const target = marker.places[0];
          const label = single
            ? target.name
            : `${marker.places.length} địa điểm`;

          return (
            <a
              key={`${marker.lat},${marker.lon}`}
              href={`/places/${target.placeId}`}
              className="cursor-pointer"
            >
              <circle
                cx={marker.x}
                cy={marker.y}
                r={single ? 7 : 11}
                className="fill-primary stroke-background"
                strokeWidth="2"
              />
              {!single && (
                <text
                  x={marker.x}
                  y={marker.y + 4}
                  textAnchor="middle"
                  className="fill-background text-[10px] font-semibold"
                >
                  {marker.places.length}
                </text>
              )}
              <text
                x={marker.x}
                y={marker.y - (single ? 12 : 16)}
                textAnchor="middle"
                className="fill-foreground text-[11px]"
              >
                {label}
              </text>
            </a>
          );
        })}
      </svg>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {layout.bounds === null
            ? ""
            : `Vĩ độ ${formatCoordinate(layout.bounds.minLat)}–${formatCoordinate(layout.bounds.maxLat)}, kinh độ ${formatCoordinate(layout.bounds.minLon)}–${formatCoordinate(layout.bounds.maxLon)}`}
        </span>
        <span>
          Vị trí là toạ độ của địa điểm trong dữ liệu, không phải GPS.
        </span>
      </div>

      {layout.skipped.length > 0 && <SkippedList skipped={layout.skipped} />}

      <ul className="mt-4 flex flex-wrap gap-2">
        {layout.markers.flatMap((marker) =>
          marker.places.map((place) => (
            <li key={place.placeId}>
              <Link
                href={`/places/${place.placeId}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-sm hover:border-primary hover:text-primary"
              >
                <span aria-hidden="true">●</span>
                {place.name}
                <span className="text-xs text-muted-foreground">
                  {place.district}
                </span>
              </Link>
            </li>
          )),
        )}
      </ul>
    </div>
  );
}

function SkippedList({
  skipped,
}: {
  skipped: readonly { placeId: string; name: string; reason: string }[];
}) {
  return (
    <div className="mt-3 rounded-md border border-warning/40 bg-warning/8 px-4 py-3">
      <p className="text-sm text-warning">
        {skipped.length} địa điểm không hiện trên bản đồ:
      </p>
      <ul className="mt-1 list-inside list-disc text-sm text-muted-foreground">
        {skipped.map((entry) => (
          <li key={entry.placeId}>
            <Link
              href={`/places/${entry.placeId}`}
              className="underline underline-offset-2 hover:text-foreground"
            >
              {entry.name}
            </Link>{" "}
            — {entry.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
