import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  return proxyTripJson(request, [tripId, "timeline", "custom-types"], {
    method: "POST",
    status: 201,
    body: await request.text(),
  });
}
