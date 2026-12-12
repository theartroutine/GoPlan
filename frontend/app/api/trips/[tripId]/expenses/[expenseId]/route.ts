import type { NextRequest } from "next/server";

import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

export async function GET(request: NextRequest, { params }: TripRouteContext<"expenseId">) {
  const { tripId, expenseId } = await params;
  return proxyTripJson(request, [tripId, "expenses", expenseId], { method: "GET", status: 200 });
}

export async function PATCH(request: NextRequest, { params }: TripRouteContext<"expenseId">) {
  const { tripId, expenseId } = await params;
  return proxyTripJson(request, [tripId, "expenses", expenseId], {
    method: "PATCH",
    status: 200,
    body: await request.text(),
  });
}

export async function DELETE(request: NextRequest, { params }: TripRouteContext<"expenseId">) {
  const { tripId, expenseId } = await params;
  return proxyTripJson(request, [tripId, "expenses", expenseId], { method: "DELETE", status: 204 });
}
