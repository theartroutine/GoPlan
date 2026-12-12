import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext<"proposalId">) {
  const { tripId, proposalId } = await params;
  return proxyTripJson(request, [tripId, "expense-proposals", proposalId, "decision"], {
    method: "POST",
    status: 200,
    body: await request.text(),
  });
}
