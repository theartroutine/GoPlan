import type { NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";

export function checklistRoute(method: "GET" | "POST" | "PATCH" | "DELETE") {
  return async (request: NextRequest, { params }: { params: Promise<{ tripId: string; taskId?: string }> }) => {
    const { tripId, taskId } = await params;
    const suffix = taskId ? `/${encodeURIComponent(taskId)}` : "";
    const result = await protectedUpstreamCall({
      path: `/api/trips/${encodeURIComponent(tripId)}/checklist${suffix}`,
      method,
      body: method === "GET" ? undefined : await request.text(),
      authorization: request.headers.get("Authorization"),
      signal: request.signal,
    });
    return setNoStoreHeaders(result.ok
      ? buildProtectedResponse(result.data, result.refreshedAccessToken, result.status)
      : result.response);
  };
}
