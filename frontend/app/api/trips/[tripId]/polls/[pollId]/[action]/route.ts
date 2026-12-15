import { NextResponse, type NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ tripId: string; pollId: string; action: string }> },
) {
  const { tripId, pollId, action } = await params;
  if (action !== "vote" && action !== "close") {
    return NextResponse.json({ detail: "Unknown poll action." }, { status: 404 });
  }
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/polls/${encodeURIComponent(pollId)}/${action}`,
    method: "POST",
    body: await request.text(),
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
  });
  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
    : result.response);
}
