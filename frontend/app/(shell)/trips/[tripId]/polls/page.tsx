"use client";

import { PollPanel } from "@/features/trips/presentation/overview-polls";
import { TripToolPage } from "@/features/trips/presentation/trip-tool-page";

export default function PollsPage() {
  return <TripToolPage title="Polls" panel={PollPanel} />;
}
