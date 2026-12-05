import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { WEEKDAYS, formatVnd, getPlace } from "../../../lib/api";
import { Attribution } from "../../../components/attribution";

export const metadata: Metadata = {
  title: "Chi tiết địa điểm — AI Travel Planner",
};

/**
 * The route is a blocking route.
 *
 * The page has to be able to answer `404` for an unknown place. With Cache
 * Components the prerendered shell would already have started the response
 * with `200`, so the status could no longer be changed. `instant = false` lets
 * the route render per request, which keeps the status code correct.
 */
export const instant = false;

/**
 * The place detail page.
 *
 * The place and its menu items are returned in a single API response, so the
 * page needs exactly one request.
 */
export default async function PlaceDetailPage({
  params,
}: {
  params: Promise<{ placeId: string }>;
}) {
  const { placeId } = await params;

  let detail: Awaited<ReturnType<typeof getPlace>> | null = null;

  try {
    detail = await getPlace(placeId);
  } catch {
    detail = null;
  }

  if (detail === null) {
    notFound();
  }

  const { place, menuItems, openingHours } = detail;

  const weekdayLabels = new Map<string, string>(
    WEEKDAYS.map((weekday) => [weekday.value, weekday.label]),
  );

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <Link href="/places" className="text-sm underline">
        ← Tìm địa điểm
      </Link>

      <header className="mb-6">
        <h1 className="mt-2 text-2xl font-semibold">{place.name}</h1>
        {place.nameEn !== null && (
          <p className="text-sm text-zinc-600">{place.nameEn}</p>
        )}
      </header>

      <section className="mb-6">
        <h2 className="mb-2 text-lg font-semibold">Thông tin</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Loại</dt>
            <dd>
              {place.categoryVi} ({place.category})
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Quận</dt>
            <dd>{place.district}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Địa chỉ</dt>
            <dd>{place.address}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Vé</dt>
            <dd>
              {place.ticketPriceVnd === 0
                ? "Miễn phí"
                : formatVnd(place.ticketPriceVnd)}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Mức giá</dt>
            <dd>{place.priceLevel}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Trong/ngoài</dt>
            <dd>
              {place.indoorOutdoor === "indoor" ? "Trong nhà" : "Ngoài trời"}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Thời gian</dt>
            <dd>{place.typicalDurationMin} phút</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-32 shrink-0 text-zinc-600">Toạ độ</dt>
            <dd>
              {place.lat}, {place.lon} ({place.coordPrecision})
            </dd>
          </div>
        </dl>

        <p className="mt-3 text-sm">{place.description}</p>

        {place.openingHoursNote !== null && (
          <p className="mt-2 text-sm text-amber-800">
            Lưu ý giờ mở cửa: {place.openingHoursNote}
          </p>
        )}
      </section>

      <section className="mb-6">
        <h2 className="mb-2 text-lg font-semibold">Giờ mở cửa</h2>
        <p className="mb-2 text-xs text-zinc-600">
          Theo giờ Việt Nam (UTC+7). Khung giờ kết thúc sau 24:00 nghĩa là sang
          ngày hôm sau.
        </p>

        {openingHours === null ? (
          <p className="text-sm text-zinc-600">
            Địa điểm này không có dữ liệu giờ mở cửa.
          </p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {openingHours.map((day) => (
                <tr key={day.weekday} className="border-b border-zinc-100">
                  <th scope="row" className="w-28 py-1 text-left font-medium">
                    {weekdayLabels.get(day.weekday) ?? day.weekday}
                  </th>
                  <td className="py-1">
                    {day.periods.length === 0
                      ? "Nghỉ"
                      : day.periods
                          .map(
                            (period) =>
                              `${period.start}–${period.end}${
                                period.overnight ? " (hôm sau)" : ""
                              }`,
                          )
                          .join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="mb-6">
        <h2 className="mb-2 text-lg font-semibold">Menu & giá</h2>
        <p className="mb-2 text-xs text-zinc-600">
          Giá vé đã nằm trong menu, không cộng thêm vào giá vé của địa điểm.
        </p>

        {menuItems.length === 0 ? (
          <p className="text-sm text-zinc-600">Địa điểm này không có menu.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {menuItems.map((item) => (
              <li
                key={item.itemId}
                className="flex items-baseline justify-between gap-4 py-2 text-sm"
              >
                <span>
                  {item.name}{" "}
                  <span className="text-xs text-zinc-500">({item.kind})</span>
                </span>
                <span className="shrink-0 font-medium">
                  {item.priceVnd === 0 ? "Miễn phí" : formatVnd(item.priceVnd)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {place.sources.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-lg font-semibold">Nguồn</h2>
          <ul className="list-inside list-disc text-sm">
            {place.sources.map((source) => (
              <li key={source.url}>
                <a
                  href={source.url}
                  className="underline"
                  rel="noreferrer"
                  target="_blank"
                >
                  {source.url}
                </a>{" "}
                <span className="text-xs text-zinc-500">
                  ({source.covers.join(", ")})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Attribution />
    </main>
  );
}
