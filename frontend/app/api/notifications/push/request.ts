import { NextResponse, type NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export async function pushRequest(
  request: NextRequest,
  method: "GET" | "POST" | "DELETE",
  path: "/api/notifications/push" | "/api/notifications/push/open" = "/api/notifications/push",
) {
  let body: string | undefined;
  if (method !== "GET") {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return NextResponse.json({ detail: "Expected JSON." }, { status: 415 });
    }
    body = await request.text();
    if (body.length > 4096) {
      return NextResponse.json({ detail: "Subscription too large." }, { status: 413 });
    }
  }

  const result = await protectedUpstreamCall({
    path,
    method,
    body,
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
  });
  return setNoStoreHeaders(result.ok
    ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
    : result.response);
}
