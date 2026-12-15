import type { NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function GET(request: NextRequest) {
  const result = await protectedUpstreamCall({
    path: "/api/trips/next-action",
    method: "GET",
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
  });

  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken)
    : result.response);
}
