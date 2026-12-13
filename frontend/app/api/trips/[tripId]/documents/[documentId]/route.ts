import type { NextRequest } from "next/server";
import type { TripRouteContext } from "@/app/api/trips/_lib/trip-json";
import { failure, forward } from "../proxy";

async function change(request: NextRequest, context: TripRouteContext<"documentId">) {
  const size = Number(request.headers.get("Content-Length"));
  if (size <= 0 || !Number.isSafeInteger(size) || size > 1024) return failure("Invalid change.", 400);
  return forward(request, await context.params, await request.text());
}

export { change as PATCH, change as DELETE };
