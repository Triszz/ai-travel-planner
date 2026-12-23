"use client";

import { useState } from "react";

import type { PlacePhotoView } from "../../lib/place-photos";

/**
 * Real place photos from verified Commons file pages.
 *
 * A broken or blocked image keeps its attribution visible and reports the
 * failure instead of expanding into a distorted or misleading placeholder.
 */
export function PlacePhotoGallery({
  photos,
  placeName,
}: {
  readonly photos: readonly PlacePhotoView[];
  readonly placeName: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());

  if (photos.length === 0) {
    return (
      <section aria-labelledby="anh" className="mt-4">
        <h2 id="anh" className="font-display text-xl font-semibold">
          Ảnh địa điểm
        </h2>
        <p className="mt-3 rounded-lg border border-border bg-surface px-4 py-6 text-sm text-muted-foreground">
          Hiện chưa có ảnh được xác minh cho địa điểm này.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="anh" className="mt-8">
      <h2 id="anh" className="font-display text-xl font-semibold">
        Ảnh địa điểm
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Ảnh từ Wikimedia Commons, giữ đúng nguồn và giấy phép của từng ảnh.
      </p>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {photos.map((photo, index) => {
          const key = `${photo.page}#${index}`;
          const isFailed = failed.has(key) || photo.imageUrl === null;

          return (
            <li
              key={key}
              className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface"
            >
              {isFailed ? (
                <div className="flex h-40 items-center justify-center px-4 text-center text-sm text-muted-foreground">
                  Không tải được ảnh từ nguồn.
                </div>
              ) : (
                <img
                  src={photo.imageUrl ?? ""}
                  alt={`${placeName} — ảnh ${index + 1} từ Wikimedia Commons`}
                  loading="lazy"
                  decoding="async"
                  className="block h-auto w-full object-contain"
                  onError={() =>
                    setFailed((current) => new Set([...current, key]))
                  }
                />
              )}
              <p className="border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
                {photo.author} · {photo.license} ·{" "}
                <a
                  href={photo.page}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all text-primary underline decoration-primary/40 underline-offset-2"
                >
                  Trang ảnh gốc
                </a>
                {photo.licenseUrl !== null && (
                  <>
                    {" · "}
                    <a
                      href={photo.licenseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary underline decoration-primary/40 underline-offset-2"
                    >
                      Giấy phép
                    </a>
                  </>
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
