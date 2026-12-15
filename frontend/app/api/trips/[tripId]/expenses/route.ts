import type { NextRequest } from "next/server";

import { extractCursor } from "@/app/api/_lib/pagination";
import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { proxyTripJson, type TripRouteContext } from "@/app/api/trips/_lib/trip-json";

const DASHBOARD_QUERY_KEYS = ["cursor", "limit", "filter", "q"] as const;
// Django's validators are short quoted hashes. Drop anything else instead of forwarding it.
const MAX_IF_NONE_MATCH_LENGTH = 256;
// Private amounts stay out of browser and proxy caches. The web client keeps the copy in memory.
const DASHBOARD_CACHE_CONTROL = "private, no-store";

function dashboardQuery(request: NextRequest): string | undefined {
  const query = new URLSearchParams();
  for (const key of DASHBOARD_QUERY_KEYS) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) query.set(key, value);
  }
  return query.toString() || undefined;
}

// Replace Django's absolute `next` link with its cursor, as the other cursor lists do.
function normalizeDashboard(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const { next, ...rest } = data as Record<string, unknown>;
  return { ...rest, next_cursor: extractCursor(typeof next === "string" ? next : null) };
}

export async function GET(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  const ifNoneMatch = request.headers.get("If-None-Match");
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/expenses`,
    method: "GET",
    query: dashboardQuery(request),
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    headers: ifNoneMatch && ifNoneMatch.length <= MAX_IF_NONE_MATCH_LENGTH
      ? { "If-None-Match": ifNoneMatch }
      : undefined,
  });
  if (!result.ok) return result.response;

  const notModified = result.status === 304;
  const response = buildProtectedResponse(
    notModified ? null : normalizeDashboard(result.data),
    result.refreshedAccessToken,
    notModified ? 304 : 200,
  );
  const etag = result.headers?.get("ETag");
  if (etag) response.headers.set("ETag", etag);
  response.headers.set("Cache-Control", DASHBOARD_CACHE_CONTROL);
  return response;
}

export async function POST(request: NextRequest, { params }: TripRouteContext) {
  const { tripId } = await params;
  return proxyTripJson(request, [tripId, "expenses"], {
    method: "POST",
    status: 201,
    body: await request.text(),
  });
}
