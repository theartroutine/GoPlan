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
import { resolvePublicAppBaseUrl } from "@/shared/http/public-origin";

// Links sent before verification required a password still point here. Opening
// one must not consume it, since mail scanners follow links too, so send the
// reader to the page that asks for the password.
export async function GET(request: NextRequest) {
  // Behind a tunnel/reverse proxy the Host header may carry the internal
  // service address, so request.url is not a safe base for browser redirects.
  const appBaseUrl = await resolvePublicAppBaseUrl();
  const token = request.nextUrl.searchParams.get("token");
  const target = new URL(token ? "/verify-email" : "/login?verify_error=invalid", appBaseUrl);
  if (token) target.searchParams.set("token", token);
  return setNoStoreHeaders(NextResponse.redirect(target));
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ detail: "Invalid request payload." }, { status: 400 });
  }
  const input = asObject(body);
  const token = getString(input, "token");
  const password = getString(input, "password");

  const upstream = await callAuthUpstream("/api/auth/verify-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password }),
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
        extractDetail(upstream.data, "Could not verify your email. Please try again."),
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
      { detail: "Invalid verification response from auth service." },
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
