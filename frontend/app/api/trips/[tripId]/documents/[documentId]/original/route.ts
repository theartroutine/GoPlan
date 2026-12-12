import type { NextRequest } from "next/server";
import type { TripRouteContext } from "@/app/api/trips/_lib/trip-json";
import { forward } from "../../proxy";

export async function GET(request: NextRequest, context: TripRouteContext<"documentId">) {
  return forward(request, await context.params, null, true);
}
