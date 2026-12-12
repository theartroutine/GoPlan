import type { Metadata } from "next";
import { Suspense } from "react";
import { TicketsPlane } from "lucide-react";

import { JoinTrip } from "@/features/trips/presentation/join-trip";

export const metadata: Metadata = {
  title: "Trip invitation | GoPlan",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function JoinPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 px-4 py-8">
      <section className="w-full max-w-md min-w-0 space-y-5 rounded-2xl border bg-card p-6 shadow-sm wrap-anywhere any-pointer-coarse:[&_button]:min-h-11">
        <div className="flex items-center gap-2 text-sm font-semibold text-primary">
          <TicketsPlane aria-hidden /> GoPlan
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Trip invitation</h1>
        <Suspense fallback={<p role="status">Opening invitation…</p>}>
          <JoinTrip />
        </Suspense>
      </section>
    </main>
  );
}
