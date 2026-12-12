import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function PATCH(
  request: NextRequest,
  { params }: TripRouteContext<"expenseId" | "userId">,
) {
  const { tripId, expenseId, userId } = await params;
  return proxyTripJson(request, [tripId, "expenses", expenseId, "contributions", userId], {
    method: "PATCH",
    status: 200,
    body: await request.text(),
  });
}
