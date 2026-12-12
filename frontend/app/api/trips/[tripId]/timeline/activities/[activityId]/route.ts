import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function PATCH(request: NextRequest, { params }: TripRouteContext<"activityId">) {
  const { tripId, activityId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "activities", activityId], {
    method: "PATCH",
    status: 200,
    body: await request.text(),
  });
}

export async function DELETE(request: NextRequest, { params }: TripRouteContext<"activityId">) {
  const { tripId, activityId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "activities", activityId], {
    method: "DELETE",
    status: 200,
  });
}
