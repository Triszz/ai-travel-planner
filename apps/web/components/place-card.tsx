import Link from "next/link";

import { formatVnd } from "../lib/api";
import type { PlaceSummary } from "../lib/api";

/**
 * A single place in the search results.
 */
export function PlaceCard({
  place,
  showOpeningStatus,
}: {
  place: PlaceSummary;
  showOpeningStatus: boolean;
}) {
  return (
    <article className="h-full rounded-lg border border-zinc-200 p-4">
      <h2 className="text-base font-semibold">
        <Link href={`/places/${place.id}`} className="hover:underline">
          {place.name}
        </Link>
      </h2>

      {place.nameEn !== null && (
        <p className="text-sm text-zinc-600">{place.nameEn}</p>
      )}

      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex gap-2">
          <dt className="text-zinc-600">Loại</dt>
          <dd>{place.categoryVi}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-600">Quận</dt>
          <dd>{place.district}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-600">Địa chỉ</dt>
          <dd className="min-w-0 break-words">{place.address}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-600">Mức giá</dt>
          <dd>{place.priceLevel}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-zinc-600">Vé</dt>
          <dd>
            {place.ticketPriceVnd === 0
              ? "Miễn phí"
              : formatVnd(place.ticketPriceVnd)}
          </dd>
        </div>
      </dl>

      {showOpeningStatus && place.openingStatus !== undefined && (
        <p
          className={`mt-3 inline-block rounded px-2 py-0.5 text-xs font-medium ${
            place.openingStatus.open
              ? "bg-emerald-100 text-emerald-800"
              : "bg-zinc-100 text-zinc-700"
          }`}
        >
          {place.openingStatus.open
            ? `Đang mở cửa lúc ${place.openingStatus.time}`
            : `Đã đóng cửa lúc ${place.openingStatus.time}`}
        </p>
      )}
    </article>
  );
}
