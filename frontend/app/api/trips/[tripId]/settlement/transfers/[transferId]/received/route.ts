import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext<"transferId">) {
  const { tripId, transferId } = await params;
  return proxyTripJson(request, [tripId, "settlement", "transfers", transferId, "received"], {
    method: "POST",
    status: 200,
  });
}
