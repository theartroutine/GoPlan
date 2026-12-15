import { NextResponse, type NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function POST(request: NextRequest, { params }: { params: Promise<{ tripId: string }> }) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return setNoStoreHeaders(NextResponse.json({ detail: "Expected JSON." }, { status: 415 }));
  }
  const { tripId } = await params;
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/transfer-captaincy`,
    method: "POST",
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    body: await request.text(),
  });
  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
    : result.response);
}
