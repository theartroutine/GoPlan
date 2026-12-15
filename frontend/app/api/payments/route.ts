import type { NextRequest } from "next/server";

import { stripPaginationUrls } from "@/app/api/_lib/pagination";
import {
  buildProtectedResponse,
  protectedUpstreamCall,
} from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function GET(request: NextRequest) {
  const query = new URLSearchParams();
  for (const key of ["limit", "offset"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) query.set(key, value);
  }

  const result = await protectedUpstreamCall({
    path: "/api/payments/",
    method: "GET",
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    query: query.toString(),
  });
  if (!result.ok) return result.response;

  return setNoStoreHeaders(
    buildProtectedResponse(stripPaginationUrls(result.data), result.refreshedAccessToken),
  );
}
