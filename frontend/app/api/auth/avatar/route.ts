import { NextRequest, NextResponse } from "next/server";

import { protectedUpload } from "@/app/api/_lib/protected-upload";
import { rejectUploadByContentLength } from "@/app/api/_lib/upload-limits";

// Must match MAX_AVATAR_BYTES on the Django side, plus multipart overhead.
const MAX_AVATAR_BYTES = 500 * 1024;
const MAX_AVATAR_BODY_BYTES = MAX_AVATAR_BYTES + 64 * 1024;

function avatarTooLargeResponse(): NextResponse {
  return NextResponse.json(
    {
      detail: `Avatar file exceeds ${MAX_AVATAR_BYTES / 1024}KB limit.`,
      error_code: "AVATAR_TOO_LARGE",
    },
    // Same status Django uses for this code, so one code has one status.
    { status: 400 },
  );
}

const AVATAR_UPSTREAM = {
  path: "/api/auth/avatar",
  unavailableDetail: "Avatar service unavailable.",
};

export async function PATCH(request: NextRequest) {
  // Check the declared size first: formData() buffers the whole body.
  const rejected = rejectUploadByContentLength(
    request.headers,
    MAX_AVATAR_BODY_BYTES,
    avatarTooLargeResponse,
  );
  if (rejected) return rejected;

  return protectedUpload(request, {
    ...AVATAR_UPSTREAM,
    method: "PATCH",
    readForm: async () => {
      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        return NextResponse.json({ detail: "Invalid request body." }, { status: 400 });
      }
      const file = formData.get("avatar");
      if (!file || !(file instanceof Blob)) {
        return NextResponse.json({ detail: "No avatar file provided." }, { status: 400 });
      }

      const djangoForm = new FormData();
      djangoForm.append("avatar", file);
      return djangoForm;
    },
  });
}

export async function DELETE(request: NextRequest) {
  return protectedUpload(request, { ...AVATAR_UPSTREAM, method: "DELETE" });
}
