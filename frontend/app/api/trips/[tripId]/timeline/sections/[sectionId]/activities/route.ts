import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext<"sectionId">) {
  const { tripId, sectionId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "sections", sectionId, "activities"], {
    method: "POST",
    status: 201,
    body: await request.text(),
  });
}
