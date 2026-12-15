import { NextResponse, type NextRequest } from "next/server";

import { buildUpstreamErrorResponse } from "@/app/api/_lib/upstream-error";
import {
  callAuthUpstream,
  extractDetail,
  normalizeErrorPayload,
} from "@/app/api/auth/_lib/upstream";

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ detail: "Invalid request payload." }, { status: 400 });
  }

  const upstream = await callAuthUpstream("/api/auth/password-reset/request", {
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
        extractDetail(upstream.data, "Failed to request password reset."),
      ),
      upstream.status,
      upstream.headers,
    );
  }

  return NextResponse.json(upstream.data);
}
