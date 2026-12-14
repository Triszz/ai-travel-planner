import Link from "next/link";

import { NotFoundState } from "../../../components/ui/state-message";

/**
 * The not-found view of a place.
 *
 * It is defined in this segment so that the boundary is closest to the page
 * that raises `notFound()`.
 */
export default function PlaceNotFound() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-12">
      <NotFoundState
        title="Không tìm thấy địa điểm"
        description="Địa điểm này không tồn tại trong dữ liệu."
        action={
          <Link
            href="/places"
            className="text-sm font-medium text-primary underline"
          >
            ← Về trang tìm địa điểm
          </Link>
        }
      />
    </div>
  );
}
