import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12">
      <h1 className="text-2xl font-semibold">Không tìm thấy trang</h1>
      <p className="mt-2 text-sm text-zinc-600">
        Địa điểm hoặc trang bạn tìm không tồn tại.
      </p>
      <Link href="/places" className="mt-4 inline-block text-sm underline">
        ← Về trang tìm địa điểm
      </Link>
    </main>
  );
}
