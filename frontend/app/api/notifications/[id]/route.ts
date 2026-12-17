import type { NextRequest } from "next/server";

import {
  buildProtectedResponse,
  protectedUpstreamCall,
} from "@/app/api/_lib/protected-upstream";

/** Reads one notification with its current server-resolved invitation status. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const authorization = request.headers.get("Authorization");

  const result = await protectedUpstreamCall({
    path: `/api/notifications/${encodeURIComponent(id)}`,
    method: "GET",
    authorization,
    signal: request.signal,
  });

  if (!result.ok) return result.response;

  return buildProtectedResponse(result.data, result.refreshedAccessToken);
}
