import type { NextRequest } from "next/server";

import { buildProtectedResponse, protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";

export type TripRouteContext<ExtraId extends string = never> = {
  params: Promise<Record<"tripId" | ExtraId, string>>;
};

type TripJsonOptions = (
  | { method: "GET"; status: 200; body?: never }
  | { method: "DELETE"; status: 200 | 204; body?: never }
  | { method: "PATCH"; status: 200; body: string }
  | { method: "POST"; status: 201; body: string }
  | { method: "POST"; status: 200; body?: string }
) & {
  // Routes build this from an allowlist; never forward the browser query as is.
  query?: string;
};

// Each route supplies its own path segments and fixed success status.
export async function proxyTripJson(
  request: NextRequest,
  segments: readonly [tripId: string, ...path: string[]],
  options: TripJsonOptions,
) {
  const result = await protectedUpstreamCall({
    path: `/api/trips/${segments.map(encodeURIComponent).join("/")}`,
    method: options.method,
    query: options.query,
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    body: options.body,
  });
  if (!result.ok) return result.response;
  return buildProtectedResponse(result.data, result.refreshedAccessToken, options.status);
}
