import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function GET(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  return proxyTripJson(request, [tripId], { method: "GET", status: 200 });
}

export async function PATCH(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  return proxyTripJson(request, [tripId], { method: "PATCH", status: 200, body: await request.text() });
}
