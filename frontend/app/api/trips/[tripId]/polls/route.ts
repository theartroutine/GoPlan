import type { NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

async function polls(request: NextRequest, { params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const create = request.method === "POST";
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/polls`,
    method: create ? "POST" : "GET",
    body: create ? await request.text() : undefined,
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
  });
  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
    : result.response);
}

export { polls as GET, polls as POST };
