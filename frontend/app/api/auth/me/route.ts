import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";

import { buildUpstreamErrorResponse } from "@/app/api/_lib/upstream-error";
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
  asObject,
  callAuthUpstream,
  extractDetail,
  extractUserPayload,
  normalizeErrorPayload,
} from "@/app/api/auth/_lib/upstream";

export async function GET() {
  const jar = await cookies();
  const sourceHeaders = await headers();
  const refreshTokenValue = jar.get(REFRESH_COOKIE_NAME)?.value;

  if (!refreshTokenValue) {
    clearRefreshAuthErrorMarker(jar);
    return NextResponse.json(
      { detail: "Not authenticated." },
      { status: 401 },
    );
  }

  const refreshResult = await refreshWithSingleFlight(
    refreshTokenValue,
    sourceHeaders,
  );

  const failureResponse = handleRefreshFailure(jar, refreshResult);
  if (failureResponse) return failureResponse;

  if (refreshResult.kind !== "success") return; // unreachable, satisfies TS

  // Django has already revoked the old refresh token. Keep the new one even if
  // loading the user fails below, or the next retry would sign the user out.
  setRefreshToken(jar, refreshResult.refreshToken);

  const meUpstream = await callAuthUpstream("/api/auth/me", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${refreshResult.accessToken}`,
    },
  }, sourceHeaders);

  if (meUpstream.kind !== "response") {
    clearRefreshAuthErrorMarker(jar);
    return NextResponse.json(
      { detail: meUpstream.detail },
      { status: meUpstream.kind === "timeout" ? 504 : 503 },
    );
  }

  if (!meUpstream.ok) {
    if (meUpstream.status === 401 || meUpstream.status === 403) {
      clearRefreshSession(jar);
      return NextResponse.json(
        { detail: "Session expired.", code: HARD_AUTH_ERROR_CODE },
        { status: 401 },
      );
    }

    clearRefreshAuthErrorMarker(jar);
    return buildUpstreamErrorResponse(
      normalizeErrorPayload(
        meUpstream.data,
        extractDetail(meUpstream.data, "Unable to load authenticated user."),
      ),
      meUpstream.status,
      meUpstream.headers,
    );
  }

  const payload = asObject(meUpstream.data);
  const userObj = asObject(payload?.user);
  const userPayload = extractUserPayload(userObj);
  if (!userPayload) {
    clearRefreshAuthErrorMarker(jar);
    return NextResponse.json(
      { detail: "Invalid user payload from auth service." },
      { status: 502 },
    );
  }

  clearRefreshAuthErrorMarker(jar);

  return setNoStoreHeaders(NextResponse.json({
    user: userPayload,
    access_token: refreshResult.accessToken,
  }));
}
