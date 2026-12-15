import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";

import { refreshWithSingleFlight } from "@/app/api/auth/_lib/refresh";
import {
  HARD_AUTH_ERROR_CODE,
  REFRESH_COOKIE_NAME,
  clearRefreshAuthErrorMarker,
  clearRefreshSession,
  handleRefreshFailure,
  setNoStoreHeaders,
  setRefreshToken,
} from "@/app/api/auth/_lib/session-state";
import {
  type UpstreamCallResult,
  callAuthUpstream,
  extractDetail,
  normalizeErrorPayload,
} from "@/app/api/auth/_lib/upstream";

type ProtectedCallOptions = {
  path: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  body?: BodyInit;
  query?: string;
  authorization?: string | null;
  /** The route's `request.signal`, so a cancelled browser request stops the Django call. */
  signal?: AbortSignal;
  /** Override the default upstream timeout for slow routes such as uploads. */
  timeoutMs?: number;
  /** Extra request headers from a route's allowlist, such as `If-None-Match`. */
  headers?: Record<string, string>;
};

type ProtectedCallSuccess = {
  ok: true;
  data: unknown;
  /** 2xx, or 304 when the route sent a validator and Django's copy is unchanged. */
  status: number;
  headers?: Headers;
  refreshedAccessToken?: string;
};

type ProtectedCallFailure = {
  ok: false;
  response: NextResponse;
};

export type ProtectedCallResult = ProtectedCallSuccess | ProtectedCallFailure;

// Django answers 304 only to a conditional request, so this needs no opt-in.
function isSuccess(upstream: { ok: boolean; status: number }): boolean {
  return upstream.ok || upstream.status === 304;
}

const UNSAFE_PATH_ENCODING_PATTERN = /%(?:00|2f|5c)/i;
const DOT_SEGMENT_PATTERN = /(?:^|\/)\.{1,2}(?:\/|$)/;

function hasUnsafePathSegment(path: string): boolean {
  return (
    !path.startsWith("/api/") ||
    UNSAFE_PATH_ENCODING_PATTERN.test(path) ||
    DOT_SEGMENT_PATTERN.test(path)
  );
}

function buildProtectedErrorResponse(
  data: unknown,
  status: number,
  upstreamHeaders?: Headers,
): NextResponse {
  const response = NextResponse.json(data, { status });
  const retryAfter = upstreamHeaders?.get("Retry-After");
  if (retryAfter) {
    response.headers.set("Retry-After", retryAfter);
  }
  return response;
}

function upstreamFailureResponse(
  upstream: Exclude<UpstreamCallResult, { kind: "response" }>,
): NextResponse {
  return NextResponse.json(
    { detail: upstream.detail },
    { status: upstream.kind === "timeout" ? 504 : 503 },
  );
}

export async function protectedUpstreamCall(
  options: ProtectedCallOptions,
): Promise<ProtectedCallResult> {
  const jar = await cookies();
  const sourceHeaders = await headers();
  const refreshToken = jar.get(REFRESH_COOKIE_NAME)?.value;

  const fullPath = options.query
    ? `${options.path}?${options.query}`
    : options.path;

  if (hasUnsafePathSegment(options.path)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          detail: "Invalid route parameter.",
          error_code: "INVALID_ROUTE_PARAMETER",
        },
        { status: 400 },
      ),
    };
  }

  const upstreamOptions = { timeoutMs: options.timeoutMs };

  const buildHeaders = (token: string): Record<string, string> => {
    const h: Record<string, string> = { ...options.headers, Authorization: `Bearer ${token}` };
    if (typeof options.body === "string") h["Content-Type"] = "application/json";
    return h;
  };

  // Attempt 1: Use client's access token if available
  if (options.authorization) {
    const upstream = await callAuthUpstream(fullPath, {
      method: options.method,
      headers: {
        ...buildHeaders(""),
        Authorization: options.authorization,
      },
      body: options.body,
      signal: options.signal,
    }, sourceHeaders, upstreamOptions);

    if (upstream.kind === "response" && isSuccess(upstream)) {
      clearRefreshAuthErrorMarker(jar);
      return { ok: true, data: upstream.data, status: upstream.status, headers: upstream.headers };
    }

    if (upstream.kind !== "response") {
      clearRefreshAuthErrorMarker(jar);
      return { ok: false, response: upstreamFailureResponse(upstream) };
    }

    if (upstream.status !== 401) {
      clearRefreshAuthErrorMarker(jar);
      return {
        ok: false,
        response: buildProtectedErrorResponse(
          normalizeErrorPayload(
            upstream.data,
            extractDetail(upstream.data, "Request failed."),
          ),
          upstream.status,
          upstream.headers,
        ),
      };
    }
    // 401 → fall through to refresh
  }

  // Attempt 2: Refresh token → get new access token → retry
  if (!refreshToken) {
    clearRefreshAuthErrorMarker(jar);
    return {
      ok: false,
      response: NextResponse.json(
        { detail: "Not authenticated." },
        { status: 401 },
      ),
    };
  }

  const refreshResult = await refreshWithSingleFlight(refreshToken, sourceHeaders);
  const failureResponse = handleRefreshFailure(jar, refreshResult);
  if (failureResponse) return { ok: false, response: failureResponse };

  if (refreshResult.kind !== "success") {
    return {
      ok: false,
      response: NextResponse.json(
        { detail: "Auth failed." },
        { status: 401 },
      ),
    };
  }

  setRefreshToken(jar, refreshResult.refreshToken);

  const retryUpstream = await callAuthUpstream(fullPath, {
    method: options.method,
    headers: buildHeaders(refreshResult.accessToken),
    body: options.body,
    signal: options.signal,
  }, sourceHeaders, upstreamOptions);

  if (retryUpstream.kind !== "response") {
    clearRefreshAuthErrorMarker(jar);
    return { ok: false, response: upstreamFailureResponse(retryUpstream) };
  }

  if (!isSuccess(retryUpstream)) {
    if (retryUpstream.status === 401) {
      clearRefreshSession(jar);
      return {
        ok: false,
        response: NextResponse.json(
          { detail: "Session expired.", code: HARD_AUTH_ERROR_CODE },
          { status: 401 },
        ),
      };
    }

    clearRefreshAuthErrorMarker(jar);
    return {
      ok: false,
      response: buildProtectedErrorResponse(
        normalizeErrorPayload(
          retryUpstream.data,
          extractDetail(retryUpstream.data, "Request failed."),
        ),
        retryUpstream.status,
        retryUpstream.headers,
      ),
    };
  }

  clearRefreshAuthErrorMarker(jar);
  return {
    ok: true,
    data: retryUpstream.data,
    status: retryUpstream.status,
    headers: retryUpstream.headers,
    refreshedAccessToken: refreshResult.accessToken,
  };
}

/**
 * Wrap response data as NextResponse, attaching X-Access-Token header if BFF refreshed.
 * Safe for no-body status codes (204, 205, 304): uses `new NextResponse(null)` instead of `.json()`.
 */
const NO_BODY_STATUS_CODES = new Set([204, 205, 304]);

export function buildProtectedResponse(
  data: unknown,
  refreshedAccessToken?: string,
  status = 200,
): NextResponse {
  const response = NO_BODY_STATUS_CODES.has(status)
    ? new NextResponse(null, { status })
    : NextResponse.json(data, { status });
  if (refreshedAccessToken) {
    response.headers.set("X-Access-Token", refreshedAccessToken);
    setNoStoreHeaders(response);
  }
  return response;
}
