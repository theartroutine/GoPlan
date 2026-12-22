import { NextRequest, NextResponse } from "next/server";

import { protectedUpload } from "@/app/api/_lib/protected-upload";
import { rejectUploadByContentLength } from "@/app/api/_lib/upload-limits";

// Must match TRIP_COVER_MAX_BYTES on the Django side.
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// The declared body may carry multipart framing on top of the file itself.
const MAX_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
const ALLOWED_COVER_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const FILE_TOO_LARGE_PAYLOAD = {
  detail: "File too large. Maximum size is 10 MB.",
  error_code: "FILE_TOO_LARGE",
};
const UNSUPPORTED_MEDIA_PAYLOAD = {
  detail: "Unsupported image type. Use JPEG, PNG, or WebP.",
  error_code: "UNSUPPORTED_MEDIA_TYPE",
};

function fileTooLargeResponse(): NextResponse {
  return NextResponse.json(FILE_TOO_LARGE_PAYLOAD, { status: 413 });
}

function unsupportedMediaResponse(): NextResponse {
  return NextResponse.json(UNSUPPORTED_MEDIA_PAYLOAD, { status: 415 });
}

export async function POST(request: NextRequest) {
  // Check the declared size first: formData() buffers the whole body.
  const rejected = rejectUploadByContentLength(
    request.headers,
    MAX_BODY_BYTES,
    fileTooLargeResponse,
  );
  if (rejected) return rejected;

  return protectedUpload(request, {
    path: "/api/media/trip-covers",
    method: "POST",
    unavailableDetail: "Upload service unavailable.",
    readForm: async () => {
      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        return NextResponse.json({ detail: "Invalid request body." }, { status: 400 });
      }
      const file = formData.get("file");
      if (!file || !(file instanceof Blob)) {
        return NextResponse.json({ detail: "No file provided." }, { status: 400 });
      }
      if (file.size > MAX_UPLOAD_BYTES) return fileTooLargeResponse();
      if (!ALLOWED_COVER_MIME_TYPES.has(file.type)) return unsupportedMediaResponse();

      const djangoForm = new FormData();
      djangoForm.append("file", file);
      return djangoForm;
    },
  });
}
