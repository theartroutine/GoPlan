import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

import { refreshWithSingleFlight } from "@/app/api/auth/_lib/refresh";
import {
  REFRESH_COOKIE_NAME,
  handleRefreshFailure,
  setNoStoreHeaders,
  setRefreshToken,
} from "@/app/api/auth/_lib/session-state";
import { rejectUploadByContentLength } from "@/app/api/_lib/upload-limits";
import { genericUpstreamDetail, withRetryAfter } from "@/app/api/_lib/upstream-error";
import { mergeHeadersWithTrustedClient } from "@/app/api/_lib/upstream-headers";
import { API_BASE_URL } from "@/shared/http/config";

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

async function resolveBearer(
  jar: Awaited<ReturnType<typeof cookies>>,
  incomingAuth: string | null,
  sourceHeaders: Headers,
): Promise<
  | { ok: true; bearer: string; refreshedAccessToken: string | null }
  | { ok: false; response: NextResponse }
> {
  if (incomingAuth) {
    return { ok: true, bearer: incomingAuth, refreshedAccessToken: null };
  }

  const refreshToken = jar.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshToken) {
    return {
      ok: false,
      response: NextResponse.json({ detail: "Not authenticated." }, { status: 401 }),
    };
  }

  const refreshResult = await refreshWithSingleFlight(refreshToken, sourceHeaders);
  const failureResponse = handleRefreshFailure(jar, refreshResult);
  if (failureResponse) return { ok: false, response: failureResponse };
  if (refreshResult.kind !== "success") {
    return {
      ok: false,
      response: NextResponse.json({ detail: "Auth failed." }, { status: 401 }),
    };
  }
  setRefreshToken(jar, refreshResult.refreshToken);
  return {
    ok: true,
    bearer: `Bearer ${refreshResult.accessToken}`,
    refreshedAccessToken: refreshResult.accessToken,
  };
}

async function callAvatarUpstream(
  method: "PATCH" | "DELETE",
  bearer: string,
  sourceHeaders: Headers,
  body?: BodyInit,
): Promise<{ data: unknown; status: number; headers?: Headers }> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/auth/avatar`, {
      method,
      headers: mergeHeadersWithTrustedClient(
        { Authorization: bearer },
        sourceHeaders,
      ),
      body,
    });
    const text = await res.text();
    try {
      return { data: text ? JSON.parse(text) : {}, status: res.status, headers: res.headers };
    } catch {
      // Never reflect a non-JSON body, and never pass one off as a success.
      const status = res.ok ? 502 : res.status;
      return { data: { detail: genericUpstreamDetail(status, "auth") }, status, headers: res.headers };
    }
  } catch {
    return {
      data: { detail: "Avatar service unavailable." },
      status: 503,
    };
  }
}

function finalize(
  result: { data: unknown; status: number; headers?: Headers },
  refreshedAccessToken: string | null,
): NextResponse {
  const response = withRetryAfter(
    NextResponse.json(result.data, { status: result.status }),
    result.headers,
  );
  if (refreshedAccessToken) {
    response.headers.set("X-Access-Token", refreshedAccessToken);
    setNoStoreHeaders(response);
  }
  return response;
}

export async function PATCH(request: NextRequest) {
  // Check the declared size first: formData() buffers the whole body.
  const rejected = rejectUploadByContentLength(
    request.headers,
    MAX_AVATAR_BODY_BYTES,
    avatarTooLargeResponse,
  );
  if (rejected) return rejected;

  const jar = await cookies();
  const incomingAuth = request.headers.get("Authorization");
  const auth = await resolveBearer(jar, incomingAuth, request.headers);
  if (!auth.ok) return auth.response;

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

  let result = await callAvatarUpstream(
    "PATCH",
    auth.bearer,
    request.headers,
    djangoForm,
  );
  let refreshedAccessToken = auth.refreshedAccessToken;

  // Only retry when the first call used the caller-provided bearer; if we
  // already refreshed and still got 401, a second refresh would consume another
  // rotation slot without changing the outcome.
  if (result.status === 401 && incomingAuth && refreshedAccessToken === null) {
    const retry = await resolveBearer(jar, null, request.headers);
    if (!retry.ok) return retry.response;
    refreshedAccessToken = retry.refreshedAccessToken ?? refreshedAccessToken;
    const retryForm = new FormData();
    retryForm.append("avatar", file);
    result = await callAvatarUpstream(
      "PATCH",
      retry.bearer,
      request.headers,
      retryForm,
    );
  }

  return finalize(result, refreshedAccessToken);
}

export async function DELETE(request: NextRequest) {
  const jar = await cookies();
  const incomingAuth = request.headers.get("Authorization");
  const auth = await resolveBearer(jar, incomingAuth, request.headers);
  if (!auth.ok) return auth.response;

  let result = await callAvatarUpstream("DELETE", auth.bearer, request.headers);
  let refreshedAccessToken = auth.refreshedAccessToken;

  if (result.status === 401 && incomingAuth && refreshedAccessToken === null) {
    const retry = await resolveBearer(jar, null, request.headers);
    if (!retry.ok) return retry.response;
    refreshedAccessToken = retry.refreshedAccessToken ?? refreshedAccessToken;
    result = await callAvatarUpstream("DELETE", retry.bearer, request.headers);
  }

  return finalize(result, refreshedAccessToken);
}
