import { NextResponse } from "next/server";

/**
 * Read a usable `Content-Length`: a positive safe integer, or null. Upload
 * routes need it before touching the body, because `request.formData()` would
 * buffer the whole multipart payload in memory first.
 */
export function readContentLength(headers: Headers): number | null {
  const raw = headers.get("Content-Length");
  if (!raw || !/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function contentLengthRequiredResponse(): NextResponse {
  return NextResponse.json(
    {
      detail: "Expected a multipart upload with a content length.",
      error_code: "CONTENT_LENGTH_REQUIRED",
    },
    { status: 400 },
  );
}

/**
 * Reject an upload before reading it. Returns a response when the declared
 * length is missing or above `maxBytes`, otherwise null. `tooLarge` builds the
 * route's own error (413, or 400 for the avatar to match Django) so each
 * route keeps its documented status and payload.
 */
export function rejectUploadByContentLength(
  headers: Headers,
  maxBytes: number,
  tooLarge: () => NextResponse,
): NextResponse | null {
  const length = readContentLength(headers);
  if (length === null) return contentLengthRequiredResponse();
  if (length > maxBytes) return tooLarge();
  return null;
}
