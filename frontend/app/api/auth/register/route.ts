import { NextResponse, type NextRequest } from "next/server";

import { buildUpstreamErrorResponse } from "@/app/api/_lib/upstream-error";
import {
  asObject,
  callAuthUpstream,
  extractDetail,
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

  const upstream = await callAuthUpstream("/api/auth/register", {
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
        extractDetail(upstream.data, "Registration failed. Please try again."),
      ),
      upstream.status,
      upstream.headers,
    );
  }

  const payload = asObject(upstream.data);
  const detail = getString(payload, "detail");

  if (!detail) {
    return NextResponse.json(
      { detail: "Invalid register response from auth service." },
      { status: 502 },
    );
  }

  return NextResponse.json({ detail }, { status: upstream.status });
}
