import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";

import { withRetryAfter } from "@/app/api/_lib/upstream-error";
import { refreshWithSingleFlight } from "@/app/api/auth/_lib/refresh";
import {
  REFRESH_COOKIE_NAME,
  handleRefreshFailure,
  setNoStoreHeaders,
  setRefreshToken,
} from "@/app/api/auth/_lib/session-state";
import {
  UPLOAD_UPSTREAM_TIMEOUT_MS,
  callAuthUpstream,
} from "@/app/api/auth/_lib/upstream";

type ProtectedUploadOptions = {
  path: string;
  method: "POST" | "PATCH" | "DELETE";
  /** Shown when Django cannot be reached. */
  unavailableDetail: string;
  /** Builds Django's form, or returns the route's own rejection. */
  readForm?: () => Promise<FormData | NextResponse>;
};

/** Rotate the session once. Returns the new access token or the failure reply. */
async function refreshAccessToken(
  jar: Awaited<ReturnType<typeof cookies>>,
  sourceHeaders: Headers,
): Promise<string | NextResponse> {
  const refreshToken = jar.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshToken) {
    return NextResponse.json({ detail: "Not authenticated." }, { status: 401 });
  }

  const result = await refreshWithSingleFlight(refreshToken, sourceHeaders);
  const failure = handleRefreshFailure(jar, result);
  if (failure) return failure;
  if (result.kind !== "success") {
    return NextResponse.json({ detail: "Auth failed." }, { status: 401 });
  }

  setRefreshToken(jar, result.refreshToken);
  return result.accessToken;
}

/**
 * Authenticate an upload, then send it to Django. Unlike
 * `protectedUpstreamCall`, a request without a bearer refreshes before its body
 * is buffered, and a final 401 keeps the session.
 *
 * Each request refreshes at most once. Only a 401 for the caller's own bearer
 * is retried: after a timeout or a lost connection Django may have saved the file.
 */
export async function protectedUpload(
  request: NextRequest,
  { path, method, unavailableDetail, readForm }: ProtectedUploadOptions,
): Promise<NextResponse> {
  const jar = await cookies();
  let authorization = request.headers.get("Authorization");
  let refreshedAccessToken: string | null = null;

  if (!authorization) {
    const refreshed = await refreshAccessToken(jar, request.headers);
    if (refreshed instanceof NextResponse) return refreshed;
    refreshedAccessToken = refreshed;
    authorization = `Bearer ${refreshed}`;
  }

  const body = await readForm?.();
  if (body instanceof NextResponse) return body;

  const send = (bearer: string) =>
    callAuthUpstream(
      path,
      { method, headers: { Authorization: bearer }, body, signal: request.signal },
      request.headers,
      { timeoutMs: body && UPLOAD_UPSTREAM_TIMEOUT_MS },
    );

  let upstream = await send(authorization);
  if (upstream.kind === "response" && upstream.status === 401 && !refreshedAccessToken) {
    const refreshed = await refreshAccessToken(jar, request.headers);
    if (refreshed instanceof NextResponse) return refreshed;
    refreshedAccessToken = refreshed;
    upstream = await send(`Bearer ${refreshed}`);
  }

  let response: NextResponse;
  if (upstream.kind === "response") {
    response = withRetryAfter(
      NextResponse.json(upstream.data ?? {}, { status: upstream.status }),
      upstream.headers,
    );
  } else if (upstream.kind === "timeout") {
    response = NextResponse.json({ detail: upstream.detail }, { status: 504 });
  } else {
    response = NextResponse.json({ detail: unavailableDetail }, { status: 503 });
  }

  if (refreshedAccessToken) {
    response.headers.set("X-Access-Token", refreshedAccessToken);
    setNoStoreHeaders(response);
  }
  return response;
}
