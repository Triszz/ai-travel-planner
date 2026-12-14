"use client";

/**
 * The last-resort error page.
 *
 * It replaces the root layout, so it may not use the app's CSS, the theme
 * script, or any component that depends on them: only plain markup with inline
 * styles. It still respects the OS colour scheme, which is the only signal
 * available at this point.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="vi">
      <head>
        <style>{`
          :root { color-scheme: light dark; }
          body {
            margin: 0;
            min-height: 100vh;
            display: grid;
            place-items: center;
            font-family: system-ui, sans-serif;
            background: light-dark(#fbf9f4, #131211);
            color: light-dark(#1c1917, #f5f1e8);
          }
          main { max-width: 28rem; padding: 2rem; text-align: center; }
          h1 { font-size: 1.25rem; margin: 0; }
          p { margin-top: 0.5rem; font-size: 0.875rem; color: light-dark(#6b6459, #a8a094); }
          button {
            margin-top: 1rem;
            padding: 0.5rem 1rem;
            border-radius: 0.5rem;
            border: 1px solid light-dark(#e6dfd2, #35312b);
            background: light-dark(#ffffff, #1c1a18);
            color: inherit;
            cursor: pointer;
          }
        `}</style>
      </head>
      <body>
        <main>
          <h1>Ứng dụng gặp lỗi</h1>
          <p>Không thể hiển thị trang. Hãy tải lại, hoặc thử lại sau.</p>
          <button type="button" onClick={() => reset()}>
            Thử lại
          </button>
          {/* `digest` identifies the server log entry; the message is not shown. */}
          {error.digest !== undefined && <p>Mã lỗi: {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}
