import Link from "next/link";

import { NotFoundState } from "../components/ui/state-message";

export default function NotFound() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-12">
      <NotFoundState
        title="Không tìm thấy trang"
        description="Địa điểm hoặc trang bạn tìm không tồn tại."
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
