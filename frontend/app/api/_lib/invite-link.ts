import { NextResponse, type NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function proxyInviteLink(request: NextRequest, path: string) {
  const post = request.method === "POST";
  if (post && request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return setNoStoreHeaders(NextResponse.json({ detail: "Expected JSON." }, { status: 415 }));
  }
  const result = await protectedUpstreamCall({
    path,
    method: post ? "POST" : "GET",
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    body: post ? await request.text() : undefined,
  });
  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
    : result.response);
}
