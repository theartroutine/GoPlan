import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";

import { buildUpstreamErrorResponse } from "@/app/api/_lib/upstream-error";
import {
  clearRefreshAuthErrorMarker,
  setNoStoreHeaders,
  setRefreshToken,
} from "@/app/api/auth/_lib/session-state";
import {
  asObject,
  callAuthUpstream,
  extractDetail,
  extractUserPayload,
  getString,
  normalizeErrorPayload,
} from "@/app/api/auth/_lib/upstream";

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ detail: "Invalid request payload." }, { status: 400 });
  }

  const upstream = await callAuthUpstream("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: request.signal,
  }, request.headers);

  if (upstream.kind !== "response") {
    return NextResponse.json(
      { detail: upstream.detail },
      { status: upstream.kind === "timeout" ? 504 : 503 },
    );
  }

  if (!upstream.ok) {
    return buildUpstreamErrorResponse(
      normalizeErrorPayload(
        upstream.data,
        extractDetail(upstream.data, "Login failed. Please try again."),
      ),
      upstream.status,
      upstream.headers,
    );
  }

  const payload = asObject(upstream.data);
  const tokens = asObject(payload?.tokens);
  const userObj = asObject(payload?.user);
  const userPayload = extractUserPayload(userObj);
  const accessToken = getString(tokens, "access");
  const refreshTokenValue = getString(tokens, "refresh");

  if (!userPayload || !accessToken || !refreshTokenValue) {
    return NextResponse.json(
      { detail: "Invalid login response from auth service." },
      { status: 502 },
    );
  }

  const jar = await cookies();
  clearRefreshAuthErrorMarker(jar);
  setRefreshToken(jar, refreshTokenValue);

  return setNoStoreHeaders(NextResponse.json({
    user: userPayload,
    access_token: accessToken,
  }));
}
