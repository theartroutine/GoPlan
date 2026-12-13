import { redirect } from "next/navigation";
import { TimelineTab } from "@/features/trips/presentation/timeline-tab";

export default async function TimelinePage({ params, searchParams }: {
  params: Promise<{ tripId: string }>;
  searchParams: Promise<{ checklist?: string | string[] }>;
}) {
  const { checklist } = await searchParams;
  if (checklist === "1" || checklist === "mine") {
    const { tripId } = await params;
    redirect(`/trips/${encodeURIComponent(tripId)}/checklist${checklist === "mine" ? "?filter=mine" : ""}`);
  }
  return <TimelineTab />;
}
