import type { Metadata } from "next";
import { Suspense } from "react";
import { SidebarLogo } from "@/features/shell/presentation/sidebar-logo";

import { JoinTrip } from "@/features/trips/presentation/join-trip";

export const metadata: Metadata = {
  title: "Trip invitation | GoPlan",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function JoinPage() {
  return (
    <main className="global-workspace grid min-h-dvh place-items-center px-4 py-8">
      <section className="w-full max-w-md min-w-0 space-y-5 wrap-anywhere [&_button]:min-h-11">
        <SidebarLogo isCollapsed={false} className="px-0" />
        <h1 className="text-xl leading-snug font-medium text-muted-foreground">Trip invitation</h1>
        <Suspense fallback={<p role="status">Opening invitation…</p>}>
          <JoinTrip />
        </Suspense>
      </section>
    </main>
  );
}
