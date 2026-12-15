import { NextResponse } from "next/server";

/**
 * `auth` keeps the sign-in wording for Django's `/api/auth/*` endpoints.
 * Everything else (trips, photos, uploads) gets neutral wording.
 */
export type UpstreamErrorScope = "auth" | "generic";

const AUTH_UNAVAILABLE_DETAIL =
  "Authentication service is temporarily unavailable.";
const UNAVAILABLE_DETAIL =
  "The service is temporarily unavailable. Please try again.";

/**
 * Neutral message for an upstream failure whose body was not usable JSON (for
 * example a proxy's HTML 502 page or a plain-text 413). The upstream body is
 * never reflected to the browser.
 */
export function genericUpstreamDetail(
  status: number,
  scope: UpstreamErrorScope = "generic",
): string {
  if (status === 413) return "The request is too large.";
  if (status === 429) return "Too many requests. Please try again later.";
  if (status === 502 || status === 503 || status === 504) {
    return scope === "auth" ? AUTH_UNAVAILABLE_DETAIL : UNAVAILABLE_DETAIL;
  }
  return "Request failed.";
}

/** Detail for a call that never produced a response (network failure). */
export function unavailableUpstreamDetail(
  scope: UpstreamErrorScope = "generic",
): string {
  return scope === "auth" ? AUTH_UNAVAILABLE_DETAIL : UNAVAILABLE_DETAIL;
}

/**
 * Copy Django's `Retry-After` onto a BFF response so the browser client can
 * back off after a 429 or 503. Accepts the raw header value or the headers.
 */
export function withRetryAfter<T extends NextResponse>(
  response: T,
  upstream?: Headers | string | null,
): T {
  const retryAfter =
    typeof upstream === "string" ? upstream : upstream?.get("Retry-After");
  if (retryAfter) {
    response.headers.set("Retry-After", retryAfter);
  }
  return response;
}

/** JSON error response that keeps the upstream status and `Retry-After`. */
export function buildUpstreamErrorResponse(
  data: unknown,
  status: number,
  upstreamHeaders?: Headers | null,
): NextResponse {
  return withRetryAfter(NextResponse.json(data, { status }), upstreamHeaders);
}
