import Link from "next/link";

import { PLACE_CATEGORIES } from "../lib/constants";
import { formatVnd } from "../lib/format";
import type { PlaceSummary } from "../lib/api";
import { PlaceImage } from "./travel/place-image";

const CATEGORY_LABELS = new Map<string, string>(
  PLACE_CATEGORIES.map((entry) => [entry.value, entry.label]),
);

/**
 * A single place in the search results.
 *
 * The illustration is drawn by the UI (the API has no images yet), the
 * opening status is a badge, and the whole card is not a link: only the name
 * is, so the text inside stays selectable.
 *
 * The hierarchy is name first, then the district, then the money as one quiet
 * line: a card is scanned for "what and where", and the rest is detail.
 */
export function PlaceCard({
  place,
  showOpeningStatus,
}: {
  place: PlaceSummary;
  showOpeningStatus: boolean;
}) {
  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-soft transition-[box-shadow,border-color] duration-200 hover:border-primary/30 hover:shadow-lifted focus-within:border-primary/40 focus-within:shadow-lifted">
      <PlaceImage
        category={place.category}
        categoryLabel={CATEGORY_LABELS.get(place.category) ?? place.categoryVi}
        name={place.name}
        size="card"
        className="rounded-none"
      />

      <div className="flex flex-1 flex-col p-5">
        <h2 className="font-display text-lg leading-snug font-semibold">
          <Link
            href={`/places/${place.id}`}
            className="transition-colors group-hover:text-primary"
          >
            {place.name}
          </Link>
        </h2>

        {place.nameEn !== null && (
          <p className="mt-0.5 text-sm text-muted-foreground">{place.nameEn}</p>
        )}

        <p className="mt-2 text-sm text-muted-foreground">
          {place.district} · {place.address}
        </p>

        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-4 text-sm">
          <span className="font-medium text-foreground">
            {place.ticketPriceVnd === 0
              ? "Miễn phí"
              : formatVnd(place.ticketPriceVnd)}
          </span>
          <span aria-hidden="true" className="text-border">
            |
          </span>
          <span
            className="text-muted-foreground"
            aria-label={`Mức giá ${place.priceLevel} trên 4`}
          >
            {"₫".repeat(place.priceLevel)}
            <span className="text-border">
              {"₫".repeat(Math.max(0, 4 - place.priceLevel))}
            </span>
          </span>

          {showOpeningStatus && place.openingStatus !== undefined && (
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-medium ${
                place.openingStatus.open
                  ? "bg-success/12 text-success"
                  : "bg-surface-muted text-muted-foreground"
              }`}
            >
              {place.openingStatus.open
                ? `Mở cửa lúc ${place.openingStatus.time}`
                : `Đóng cửa lúc ${place.openingStatus.time}`}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
