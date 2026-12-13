import type { ComponentType } from "react";

import { useTripContext } from "./trip-context";

export function TripToolPage({ title, panel: Panel }: {
  title?: string;
  panel: ComponentType<{ tripId: string; terminal: boolean }>;
}) {
  const { tripId, data } = useTripContext();
  if (!data) return null;

  const terminal = data.trip.status === "COMPLETED" || data.trip.status === "CANCELLED";
  const content = <Panel key={tripId} tripId={tripId} terminal={terminal} />;
  if (!title) return content;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 pt-2 text-sm">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {content}
    </div>
  );
}
