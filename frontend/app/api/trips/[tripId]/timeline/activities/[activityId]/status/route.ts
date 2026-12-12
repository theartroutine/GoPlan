import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext<"activityId">) {
  const { tripId, activityId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "activities", activityId, "status"], {
    method: "POST",
    status: 200,
    body: await request.text(),
  });
}
