import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function PATCH(request: NextRequest, { params }: TripRouteContext<"sectionId">) {
  const { tripId, sectionId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "sections", sectionId], {
    method: "PATCH",
    status: 200,
    body: await request.text(),
  });
}

export async function DELETE(request: NextRequest, { params }: TripRouteContext<"sectionId">) {
  const { tripId, sectionId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "sections", sectionId], {
    method: "DELETE",
    status: 200,
  });
}
