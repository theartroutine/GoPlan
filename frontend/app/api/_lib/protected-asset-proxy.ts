import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { refreshWithSingleFlight } from "@/app/api/auth/_lib/refresh";
import {
  REFRESH_COOKIE_NAME,
  handleRefreshFailure,
  setRefreshToken,
} from "@/app/api/auth/_lib/session-state";
import {
  buildUpstreamErrorResponse,
  genericUpstreamDetail,
} from "@/app/api/_lib/upstream-error";
import { mergeHeadersWithTrustedClient } from "@/app/api/_lib/upstream-headers";
import { API_BASE_URL } from "@/shared/http/config";

type AuthResult =
  | { ok: true; bearer: string; refreshedAccessToken: string | null }
  | { ok: false; response: NextResponse };

export type AssetRequest = Pick<NextRequest, "headers" | "signal" | "method">;

type ProxyProtectedAssetOptions = {
  request: AssetRequest;
  upstreamPath: string;
  fallbackDetail: string;
  serviceUnavailableDetail: string;
  method?: string;
  body?: BodyInit | null;
  buildUpstreamHeaders?: (
    request: Pick<NextRequest, "headers">,
    bearer: string,
  ) => Record<string, string>;
  finalizeResponse: (
    upstream: Response,
    fallbackDetail: string,
    refreshedAccessToken: string | null,
  ) => Promise<NextResponse>;
};

export function extractRangeHeader(
  request: Pick<NextRequest, "headers">,
): string | null {
  return (
    request.headers.get("Range") ??
    Array.from(request.headers.entries()).find(
      ([name]) => name.toLowerCase() === "range",
    )?.[1] ??
    null
  );
}

export function buildProtectedRangeHeaders(
  request: Pick<NextRequest, "headers">,
  bearer: string,
) {
  const headers: Record<string, string> = { Authorization: bearer };
  const range = extractRangeHeader(request);
  if (range) headers.Range = range;
  return headers;
}

function assetCredentials(
  jar: Awaited<ReturnType<typeof cookies>>,
  incomingAuth: string | null,
): AuthResult | { refreshToken: string } {
  if (incomingAuth) {
    return { ok: true, bearer: incomingAuth, refreshedAccessToken: null };
  }

  const refreshToken = jar.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshToken) {
    return {
      ok: false,
      response: NextResponse.json({ detail: "Not authenticated." }, { status: 401 }),
    };
  }

  return { refreshToken };
}

// Check for a possible session without rotating a cookie before upload validation.
export async function missingAssetCredentials(request: AssetRequest) {
  const credentials = assetCredentials(await cookies(), request.headers.get("Authorization"));
  return "response" in credentials ? credentials.response : null;
}

async function resolveBearer(
  jar: Awaited<ReturnType<typeof cookies>>,
  incomingAuth: string | null,
  sourceHeaders: Headers,
): Promise<AuthResult> {
  const credentials = assetCredentials(jar, incomingAuth);
  if (!("refreshToken" in credentials)) return credentials;
  const { refreshToken } = credentials;
  const refreshResult = await refreshWithSingleFlight(refreshToken, sourceHeaders);
  const failureResponse = handleRefreshFailure(jar, refreshResult);
  if (failureResponse) return { ok: false, response: failureResponse };
  if (refreshResult.kind !== "success") {
    return {
      ok: false,
      response: NextResponse.json({ detail: "Auth failed." }, { status: 401 }),
    };
  }

  setRefreshToken(jar, refreshResult.refreshToken);
  return {
    ok: true,
    bearer: `Bearer ${refreshResult.accessToken}`,
    refreshedAccessToken: refreshResult.accessToken,
  };
}

export async function fetchAsset(
  request: AssetRequest,
  upstreamPath: string,
  init: RequestInit,
): Promise<Response> {
  const upstream = await fetch(`${API_BASE_URL}${upstreamPath}`, {
    ...init,
    headers: mergeHeadersWithTrustedClient(init.headers, request.headers),
    // The signal also opts out of Next.js fetch deduplication and its response clone.
    signal: request.signal,
    cache: "no-store",
  });

  // Next.js runs GET handlers for HEAD but never drains their bodies.
  if (request.method === "HEAD" && upstream.body) {
    await upstream.body.cancel();
    return new Response(null, upstream);
  }
  return upstream;
}

export async function jsonErrorResponse(
  upstream: Response,
  fallbackDetail: string,
): Promise<NextResponse> {
  const text = await upstream.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : { detail: fallbackDetail };
  } catch {
    // Never reflect a non-JSON upstream body (for example a proxy's HTML page).
    data = { detail: genericUpstreamDetail(upstream.status) };
  }

  return buildUpstreamErrorResponse(data, upstream.status, upstream.headers);
}

export async function proxyProtectedAsset({
  request,
  upstreamPath,
  fallbackDetail,
  serviceUnavailableDetail,
  method = "GET",
  body = null,
  buildUpstreamHeaders = (_request, bearer) => ({ Authorization: bearer }),
  finalizeResponse,
}: ProxyProtectedAssetOptions): Promise<NextResponse> {
  const jar = await cookies();
  const incomingAuth = request.headers.get("Authorization");
  const auth = await resolveBearer(jar, incomingAuth, request.headers);
  if (!auth.ok) return auth.response;

  const fetchWithBearer = (bearer: string) =>
    fetchAsset(request, upstreamPath, {
      method,
      headers: buildUpstreamHeaders(request, bearer),
      body,
    });

  let upstream: Response;
  try {
    upstream = await fetchWithBearer(auth.bearer);
  } catch {
    return NextResponse.json(
      { detail: serviceUnavailableDetail },
      { status: 503 },
    );
  }

  let refreshedAccessToken = auth.refreshedAccessToken;
  if (upstream.status === 401 && incomingAuth && refreshedAccessToken === null) {
    const retry = await resolveBearer(jar, null, request.headers);
    if (!retry.ok) return retry.response;
    refreshedAccessToken = retry.refreshedAccessToken;
    try {
      upstream = await fetchWithBearer(retry.bearer);
    } catch {
      return NextResponse.json(
        { detail: serviceUnavailableDetail },
        { status: 503 },
      );
    }
  }

  return finalizeResponse(upstream, fallbackDetail, refreshedAccessToken);
}
