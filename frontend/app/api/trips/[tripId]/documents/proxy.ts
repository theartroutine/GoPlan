import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { proxyProtectedAsset } from "@/app/api/_lib/protected-asset-proxy";
import { setNoStoreHeaders } from "@/app/api/auth/_lib/session-state";
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from "@/features/documents/limits";

export function failure(detail: string, status: number) {
  return setNoStoreHeaders(NextResponse.json({ detail }, { status }));
}

export async function forward(
  request: NextRequest,
  { tripId, documentId }: { tripId: string; documentId?: string },
  body: BodyInit | null = null,
  original = false,
) {
  if (!z.uuid().safeParse(tripId).success ||
      (documentId !== undefined && !z.uuid().safeParse(documentId).success)) {
    return failure("Invalid document path.", 400);
  }
  const path = `/api/trips/${tripId}/documents${documentId ? "/" + documentId : ""}`;
  const response = await proxyProtectedAsset({
    request,
    upstreamPath: original ? path + "/original" : path,
    method: request.method,
    body,
    fallbackDetail: "Document request failed.",
    serviceUnavailableDetail: "Documents are temporarily unavailable.",
    buildUpstreamHeaders: (_, bearer) => {
      const headers: Record<string, string> = { Authorization: bearer };
      if (body) headers["Content-Type"] = request.headers.get("Content-Type") ?? "";
      return headers;
    },
    async finalizeResponse(upstream, detail, refreshed) {
      const type = upstream.headers.get("Content-Type") ?? "";
      const headers = new Headers({ "Content-Type": type, "X-Content-Type-Options": "nosniff" });
      if (refreshed) headers.set("X-Access-Token", refreshed);
      if (original && upstream.ok) {
        const size = Number(upstream.headers.get("Content-Length"));
        const disposition = upstream.headers.get("Content-Disposition") ?? "";
        if (!DOCUMENT_TYPES.includes(type) || !disposition.startsWith("attachment;") ||
            !Number.isSafeInteger(size) || size <= 0 || size > MAX_DOCUMENT_BYTES) {
          await upstream.body?.cancel();
          return failure(detail, 502);
        }
        headers.set("Content-Length", String(size));
        headers.set("Content-Disposition", disposition);
        headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
      } else if (upstream.status !== 204 && !type.startsWith("application/json")) {
        await upstream.body?.cancel();
        return failure(detail, upstream.ok ? 502 : upstream.status);
      }
      const retry = upstream.headers.get("Retry-After");
      if (retry) headers.set("Retry-After", retry);

      // Lock the upload response before staging cleanup yields. Otherwise Undici
      // can collect the upstream Response and cancel its still-unread stream.
      const responseBody = request.method === "POST" && upstream.body
        ? upstream.body.pipeThrough(new TransformStream())
        : upstream.body;
      return new NextResponse(responseBody, { status: upstream.status, headers });
    },
  });
  return setNoStoreHeaders(response);
}
