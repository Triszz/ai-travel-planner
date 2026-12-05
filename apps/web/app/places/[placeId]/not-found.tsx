import Link from "next/link";

/**
 * The not-found view of a place.
 *
 * It is defined in this segment so that the boundary is closest to the page
 * that raises `notFound()`.
 */
export default function PlaceNotFound() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12">
      <h1 className="text-2xl font-semibold">Không tìm thấy địa điểm</h1>
      <p className="mt-2 text-sm text-zinc-600">
        Địa điểm này không tồn tại trong dữ liệu.
      </p>
      <Link href="/places" className="mt-4 inline-block text-sm underline">
        ← Về trang tìm địa điểm
      </Link>
    </main>
  );
}
