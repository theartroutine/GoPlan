import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  // The optional body carries the retry key; older callers send none.
  return proxyTripJson(request, [tripId, "settlement", "finalize"], {
    method: "POST",
    status: 200,
    body: (await request.text()) || undefined,
  });
}
