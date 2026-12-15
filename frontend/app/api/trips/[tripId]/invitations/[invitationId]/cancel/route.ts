import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function POST(request: NextRequest, { params }: TripRouteContext<"invitationId">) {
  const { tripId, invitationId } = await params;
  return proxyTripJson(request, [tripId, "invitations", invitationId, "cancel"], { method: "POST", status: 200 });
}
