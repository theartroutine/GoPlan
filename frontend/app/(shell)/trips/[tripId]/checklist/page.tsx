"use client";

import { useSearchParams } from "next/navigation";
import { ChecklistPanel } from "@/features/checklists/presentation/trip-checklist";
import { TripToolPage } from "@/features/trips/presentation/trip-tool-page";

function Tasks({ tripId, terminal }: { tripId: string; terminal: boolean }) {
  const mine = useSearchParams()?.get("filter") === "mine";
  return <ChecklistPanel key={String(mine)} tripId={tripId} terminal={terminal} myTasks={mine} />;
}

export default function ChecklistPage() {
  return <TripToolPage panel={Tasks} />;
}
