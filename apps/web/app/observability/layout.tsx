import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Vận hành",
};

/**
 * The observability section.
 *
 * Every page under it is read-only: there is no form that changes anything,
 * and the API it calls has no write route. The access check itself is on the
 * backend; a page here that the caller may not read shows the API's refusal
 * rather than hiding the data.
 */
export default function ObservabilityLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <div className="mx-auto w-full max-w-5xl px-4 py-8">{children}</div>;
}
