import Link from "next/link";

import { Attribution } from "../components/attribution";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12">
      <h1 className="text-3xl font-semibold">AI Travel Planner</h1>
      <p className="mt-2 text-zinc-600">
        Lập lịch trình tham quan TP.HCM với giờ mở cửa và giá vé từ dữ liệu
        chung của nhóm.
      </p>

      <div className="mt-6 rounded-lg border border-zinc-200 p-4">
        <h2 className="text-lg font-medium">Lập lịch trình</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Nhờ agent gợi ý điểm dừng, xem lại và lưu lịch trình cho cả nhóm.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link
            href="/plan"
            className="inline-block rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
          >
            Lập lịch trình
          </Link>
          <Link
            href="/login"
            className="inline-block rounded border border-zinc-300 px-4 py-2 text-sm font-medium"
          >
            Đăng nhập
          </Link>
          <Link
            href="/register"
            className="inline-block rounded border border-zinc-300 px-4 py-2 text-sm font-medium"
          >
            Đăng ký
          </Link>
        </div>
      </div>

      <div className="mt-6 rounded-lg border border-zinc-200 p-4">
        <h2 className="text-lg font-medium">Tìm địa điểm</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Lọc theo loại địa điểm, quận, giờ mở cửa và mức giá.
        </p>
        <Link
          href="/places"
          className="mt-3 inline-block rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Mở trang tìm kiếm
        </Link>
      </div>

      <Attribution />
    </main>
  );
}
