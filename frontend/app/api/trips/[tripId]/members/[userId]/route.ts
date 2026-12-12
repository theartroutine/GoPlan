import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function DELETE(request: NextRequest, { params }: TripRouteContext<"userId">) {
  const { tripId, userId } = await params;
  return proxyTripJson(request, [tripId, "members", userId], { method: "DELETE", status: 200 });
}
