/**
 * A responsive SVG map of one place, projected from real stored coordinates.
 *
 * A single coordinate has no intrinsic bounds, so the pin is shown in a fixed
 * frame rather than at an arbitrarily computed position. The grid is a scale
 * reference, not a street map; the OpenStreetMap link provides full context.
 */

const VIEWPORT = { width: 720, height: 360, padding: 32 } as const;

export interface DetailMapPlace {
  readonly name: string;
  readonly district: string;
  readonly address: string;
  readonly lat: number;
  readonly lon: number;
}

export type DetailMapLayout = {
  readonly width: number;
  readonly height: number;
} & (
  | {
      readonly status: "ready";
      readonly x: number;
      readonly y: number;
      readonly osmUrl: string;
    }
  | {
      readonly status: "unavailable";
      readonly reason: string;
    }
);

function usable(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/** Lays out the pin, or explains why no truthful pin can be drawn. */
export function layoutDetailMap(place: DetailMapPlace): DetailMapLayout {
  if (!usable(place.lat, -90, 90)) {
    return {
      status: "unavailable",
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      reason: "Vĩ độ của địa điểm này không hợp lệ.",
    };
  }

  if (!usable(place.lon, -180, 180)) {
    return {
      status: "unavailable",
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      reason: "Kinh độ của địa điểm này không hợp lệ.",
    };
  }

  return {
    status: "ready",
    x: (VIEWPORT.width - VIEWPORT.padding * 2) / 2 + VIEWPORT.padding,
    y: (VIEWPORT.height - VIEWPORT.padding * 2) / 2 + VIEWPORT.padding,
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    osmUrl: `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lon}#map=17/${place.lat}/${place.lon}`,
  };
}
