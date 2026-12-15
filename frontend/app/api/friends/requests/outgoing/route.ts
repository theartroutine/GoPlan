import type { NextRequest } from "next/server";

import { normalizeCursorPaginatedResponse, stripPaginationUrls } from "@/app/api/_lib/pagination";
import {
  buildProtectedResponse,
  protectedUpstreamCall,
} from "@/app/api/_lib/protected-upstream";

export async function GET(request: NextRequest) {
  const authorization = request.headers.get("Authorization");
  const searchParams = request.nextUrl.searchParams;
  const query = searchParams.toString();

  const result = await protectedUpstreamCall({
    path: "/api/friends/requests/outgoing",
    method: "GET",
    authorization,
    signal: request.signal,
    query: query || undefined,
  });

  if (!result.ok) return result.response;

  return buildProtectedResponse(
    { ...stripPaginationUrls(result.data), next: normalizeCursorPaginatedResponse(result.data).next },
    result.refreshedAccessToken,
  );
}
