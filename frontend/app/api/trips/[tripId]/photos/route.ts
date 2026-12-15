import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { normalizeCursorPaginatedResponse } from "@/app/api/_lib/pagination";
import {
  buildProtectedResponse,
  protectedUpstreamCall,
} from "@/app/api/_lib/protected-upstream";
import { rejectUploadByContentLength } from "@/app/api/_lib/upload-limits";
import { REFRESH_COOKIE_NAME } from "@/app/api/auth/_lib/session-state";
import { UPLOAD_UPSTREAM_TIMEOUT_MS } from "@/app/api/auth/_lib/upstream";
import {
  TRIP_PHOTO_MAX_BODY_BYTES,
  TRIP_PHOTO_MAX_FILE_BYTES,
  TRIP_PHOTO_MAX_FILES,
  TRIP_PHOTO_MAX_TOTAL_UPLOAD_BYTES,
  hasKnownUnsupportedTripPhotoMime,
  isTripPhotoSvgFile,
  totalTripPhotoFileBytes,
} from "@/features/trips/domain/photo-constraints";

type RouteContext = { params: Promise<{ tripId: string }> };

function buildQuery(searchParams: URLSearchParams): string | undefined {
  const query = new URLSearchParams();
  const cursor = searchParams.get("cursor");
  const pageSize = searchParams.get("page_size");
  if (cursor) query.set("cursor", cursor);
  if (pageSize) query.set("page_size", pageSize);
  const value = query.toString();
  return value.length > 0 ? value : undefined;
}

function isFile(value: FormDataEntryValue): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

function uploadTooLargeResponse(): NextResponse {
  return NextResponse.json(
    {
      detail: "Upload body is too large. Upload at most 50 MiB of photos at a time.",
      error_code: "UPLOAD_TOO_LARGE",
    },
    { status: 413 },
  );
}

function validateFiles(files: File[]): NextResponse | null {
  if (files.length === 0) {
    return NextResponse.json(
      {
        detail: "Select at least one photo to upload.",
        error_code: "NO_FILES",
      },
      { status: 400 },
    );
  }
  if (files.length > TRIP_PHOTO_MAX_FILES) {
    return NextResponse.json(
      {
        detail: `Upload at most ${TRIP_PHOTO_MAX_FILES} photos at a time.`,
        error_code: "TOO_MANY_FILES",
      },
      { status: 400 },
    );
  }
  for (const file of files) {
    if (file.size > TRIP_PHOTO_MAX_FILE_BYTES) {
      return NextResponse.json(
        {
          detail: "Photo exceeds 10 MiB limit.",
          error_code: "PHOTO_TOO_LARGE",
        },
        { status: 413 },
      );
    }
    if (isTripPhotoSvgFile(file) || hasKnownUnsupportedTripPhotoMime(file)) {
      return NextResponse.json(
        {
          detail: "Unsupported image format. Use JPEG, PNG, or WebP.",
          error_code: "UNSUPPORTED_IMAGE_TYPE",
        },
        { status: 415 },
      );
    }
  }

  if (totalTripPhotoFileBytes(files) > TRIP_PHOTO_MAX_TOTAL_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        detail: "Upload at most 50 MiB of photos at a time.",
        error_code: "PHOTO_UPLOAD_TOO_LARGE",
      },
      { status: 413 },
    );
  }

  return null;
}

function buildDjangoForm(files: File[], source: FormData): FormData {
  const form = new FormData();
  for (const field of ["review_id", "actor_id"]) {
    const value = source.get(field);
    if (typeof value === "string") form.append(field, value);
  }
  for (const file of files) {
    form.append("files", file, file.name);
  }
  return form;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const { tripId } = await context.params;
  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/photos`,
    method: "GET",
    query: buildQuery(request.nextUrl.searchParams),
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
  });
  if (!result.ok) return result.response;
  // Django's DRF `next`/`previous` are internal URLs: return bare cursors.
  return buildProtectedResponse(
    normalizeCursorPaginatedResponse(result.data),
    result.refreshedAccessToken,
    result.status,
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { tripId } = await context.params;
  // Check the declared size first: formData() buffers the whole body.
  const bodyRejected = rejectUploadByContentLength(
    request.headers,
    TRIP_PHOTO_MAX_BODY_BYTES,
    uploadTooLargeResponse,
  );
  if (bodyRejected) return bodyRejected;
  // Do not buffer an upload that cannot be authenticated.
  if (!request.headers.get("Authorization") && !(await cookies()).get(REFRESH_COOKIE_NAME)?.value) {
    return NextResponse.json({ detail: "Not authenticated." }, { status: 401 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ detail: "Invalid request body." }, { status: 400 });
  }

  const files = formData.getAll("files").filter(isFile);
  const invalidResponse = validateFiles(files);
  if (invalidResponse) return invalidResponse;

  const result = await protectedUpstreamCall({
    path: `/api/trips/${encodeURIComponent(tripId)}/photos`,
    method: "POST",
    authorization: request.headers.get("Authorization"),
    signal: request.signal,
    body: buildDjangoForm(files, formData),
    timeoutMs: UPLOAD_UPSTREAM_TIMEOUT_MS,
  });
  if (!result.ok) return result.response;
  return buildProtectedResponse(result.data, result.refreshedAccessToken, result.status);
}
