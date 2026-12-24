/**
 * Where to draw the pins of the visit map.
 *
 * The repository has coordinates for every place but no map renderer, so the
 * map is drawn as SVG from the real latitude and longitude - no tile service,
 * no invented position, no decorative image standing in for a map.
 *
 * The projection is the plain equirectangular one, which is exact enough at
 * city scale and, unlike a Mercator, needs no trigonometry to explain:
 *
 *   x = (lon - minLon) / (maxLon - minLon) * width
 *   y = (maxLat - lat) / (maxLat - minLat) * height     (north is up)
 *
 * Two things it refuses to do:
 * - It never places a pin from a missing or impossible coordinate. Such a
 *   place is returned in `skipped`, so the page can say so.
 * - It never collapses distinct places onto one point silently. Places that
 *   share a coordinate are grouped into one marker with a count, so a member
 *   with three visits to one market sees "3", not one pin hiding two.
 */

/** The box a pin may be drawn in, in SVG units. */
export interface MapViewport {
  readonly width: number;
  readonly height: number;
  /** Keeps pins off the edges. */
  readonly padding: number;
}

/** One place to draw, as the API returned it. */
export interface MapPointInput {
  readonly placeId: string;
  readonly name: string;
  readonly district: string;
  readonly lat: number;
  readonly lon: number;
}

/** One drawn marker: a point, or several places at the same coordinate. */
export interface MapMarker {
  readonly x: number;
  readonly y: number;
  readonly lat: number;
  readonly lon: number;
  readonly places: readonly {
    readonly placeId: string;
    readonly name: string;
    readonly district: string;
  }[];
}

export interface MapLayout {
  readonly markers: readonly MapMarker[];
  /** Points that cannot be drawn, with the reason. */
  readonly skipped: readonly {
    readonly placeId: string;
    readonly name: string;
    readonly reason: string;
  }[];
  /** The coordinate box actually used, or null when nothing is drawable. */
  readonly bounds: {
    readonly minLat: number;
    readonly maxLat: number;
    readonly minLon: number;
    readonly maxLon: number;
  } | null;
}

const DEFAULT_VIEWPORT: MapViewport = {
  width: 720,
  height: 420,
  padding: 28,
};

function isUsable(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/**
 * Lays out the pins.
 *
 * A single point (or several at one spot) is centred: with a zero-width box
 * the scale would divide by zero, so the degenerate case is handled explicitly
 * rather than by a guard that silently returns NaN.
 */
export function layoutVisitMap(
  points: readonly MapPointInput[],
  viewport: MapViewport = DEFAULT_VIEWPORT,
): MapLayout {
  const innerWidth = Math.max(0, viewport.width - viewport.padding * 2);
  const innerHeight = Math.max(0, viewport.height - viewport.padding * 2);

  const drawable: MapPointInput[] = [];
  const skipped: { placeId: string; name: string; reason: string }[] = [];

  for (const point of points) {
    if (!isUsable(point.lat, -90, 90)) {
      skipped.push({
        placeId: point.placeId,
        name: point.name,
        reason: "thiếu hoặc sai vĩ độ",
      });
      continue;
    }
    if (!isUsable(point.lon, -180, 180)) {
      skipped.push({
        placeId: point.placeId,
        name: point.name,
        reason: "thiếu hoặc sai kinh độ",
      });
      continue;
    }

    drawable.push(point);
  }

  if (drawable.length === 0) {
    return { markers: [], skipped, bounds: null };
  }

  const minLat = Math.min(...drawable.map((point) => point.lat));
  const maxLat = Math.max(...drawable.map((point) => point.lat));
  const minLon = Math.min(...drawable.map((point) => point.lon));
  const maxLon = Math.max(...drawable.map((point) => point.lon));

  const spanLat = maxLat - minLat;
  const spanLon = maxLon - minLon;

  const x = (lon: number): number =>
    spanLon === 0
      ? viewport.padding + innerWidth / 2
      : viewport.padding + ((lon - minLon) / spanLon) * innerWidth;

  const y = (lat: number): number =>
    spanLat === 0
      ? viewport.padding + innerHeight / 2
      : viewport.padding + ((maxLat - lat) / spanLat) * innerHeight;

  // One marker per coordinate, so coincident places are counted, not hidden.
  const grouped = new Map<string, MapMarker>();

  for (const point of drawable) {
    const key = `${point.lat},${point.lon}`;
    const existing = grouped.get(key);
    const place = {
      placeId: point.placeId,
      name: point.name,
      district: point.district,
    };

    if (existing === undefined) {
      grouped.set(key, {
        x: x(point.lon),
        y: y(point.lat),
        lat: point.lat,
        lon: point.lon,
        places: [place],
      });
    } else {
      grouped.set(key, {
        ...existing,
        places: [...existing.places, place],
      });
    }
  }

  return {
    markers: [...grouped.values()],
    skipped,
    bounds: { minLat, maxLat, minLon, maxLon },
  };
}

/**
 * Rounds a coordinate for display.
 *
 * The dataset records how precise a coordinate is (`coordPrecision`), so the
 * map never claims more digits than were measured: four decimals is about 11 m,
 * enough to distinguish neighbouring places in a city.
 */
export function formatCoordinate(value: number): string {
  return value.toFixed(4);
}
