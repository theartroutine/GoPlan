import { openAsBlob } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NextRequest } from "next/server";

import type { TripRouteContext } from "@/app/api/trips/_lib/trip-json";
import { MAX_DOCUMENT_BYTES } from "@/features/documents/limits";
import { failure, forward } from "./proxy";

export async function GET(request: NextRequest, context: TripRouteContext) {
  return forward(request, await context.params);
}

export async function POST(request: NextRequest, context: TripRouteContext) {
  const limit = MAX_DOCUMENT_BYTES + 64 * 1024;
  const tooLarge = () => failure("Upload one file up to 10 MiB.", 413);
  const size = Number(request.headers.get("Content-Length"));
  if (size > limit) return tooLarge();
  if (!request.body || !Number.isSafeInteger(size) || size <= 0 ||
      !/^multipart\/form-data;/i.test(request.headers.get("Content-Type") ?? "")) {
    return failure("Expected a multipart document with a content length.", 400);
  }

  // A disk-backed Blob lets the protected proxy retry after refresh without
  // retaining the multipart body in memory. Only remove our own staging path.
  const directory = await mkdtemp(join(tmpdir(), "goplan-document-"));
  const path = join(directory, "upload");
  try {
    const handle = await open(path, "wx", 0o600);
    let bytes = 0;
    try {
      const reader = request.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > limit) {
          await reader.cancel();
          return tooLarge();
        }
        await handle.writeFile(value);
      }
    } finally {
      await handle.close();
    }
    if (bytes !== size) return failure("Incomplete upload.", 400);
    return await forward(request, await context.params, await openAsBlob(path));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
