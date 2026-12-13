import { redirect } from "next/navigation";
import { OverviewTab } from "@/features/trips/presentation/overview-tab";

export default async function OverviewPage({ params, searchParams }: {
  params: Promise<{ tripId: string }>;
  searchParams: Promise<{ polls?: string | string[] }>;
}) {
  // Older notifications pointed to a disclosure on Overview.
  if ((await searchParams).polls === "1") {
    const { tripId } = await params;
    redirect(`/trips/${encodeURIComponent(tripId)}/polls`);
  }
  return <OverviewTab />;
}
