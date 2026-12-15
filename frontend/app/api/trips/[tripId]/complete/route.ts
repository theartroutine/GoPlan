import type { NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";

export async function POST(request: NextRequest, { params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const authorization = request.headers.get("Authorization");
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/complete`,
    method: "POST",
    authorization,
    signal: request.signal,
    body: await request.text() || undefined,
  });
  if (!result.ok) return result.response;
  return buildProtectedResponse(result.data, result.refreshedAccessToken);
}
