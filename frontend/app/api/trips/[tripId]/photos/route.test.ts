import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const protectedUpstreamMock = vi.hoisted(() => ({
  buildProtectedResponse: vi.fn(
    (data: unknown, refreshedAccessToken?: string, status = 200) => {
      const response = Response.json(data, { status });
      if (refreshedAccessToken) response.headers.set("X-Access-Token", refreshedAccessToken);
      return response;
    },
  ),
  protectedUpstreamCall: vi.fn(),
}));

const nextHeadersMock = vi.hoisted(() => ({
  cookies: vi.fn(),
}));

const refreshMock = vi.hoisted(() => ({
  refreshWithSingleFlight: vi.fn(),
}));

const sessionStateMock = vi.hoisted(() => ({
  REFRESH_COOKIE_NAME: "refresh_token",
  handleRefreshFailure: vi.fn(),
  setNoStoreHeaders: vi.fn((response: Response) => response),
  setRefreshToken: vi.fn(),
}));

vi.mock("@/app/api/_lib/protected-upstream", () => protectedUpstreamMock);
vi.mock("next/headers", () => nextHeadersMock);
vi.mock("@/app/api/auth/_lib/refresh", () => refreshMock);
vi.mock("@/app/api/auth/_lib/session-state", () => sessionStateMock);
vi.mock("@/shared/http/config", () => ({
  API_BASE_URL: "https://api.example.com",
}));

const TRIP_ID = "11111111-1111-1111-1111-111111111111";

function buildGetRequest(query = "") {
  return {
    headers: new Headers({ Authorization: "Bearer access-token" }),
    nextUrl: new URL(`http://localhost/api/trips/${TRIP_ID}/photos${query}`),
  };
}

function buildPostRequest(formData: FormData, signal = new AbortController().signal) {
  return {
    // Browsers always declare the multipart length; the route requires it.
    headers: new Headers({
      Authorization: "Bearer access-token",
      "Content-Length": "2048",
    }),
    formData: vi.fn().mockResolvedValue(formData),
    signal,
  };
}

function buildPostRequestWithHeaders(headers: Headers, formData = new FormData()) {
  return {
    headers,
    formData: vi.fn().mockResolvedValue(formData),
  };
}

describe("BFF /api/trips/[tripId]/photos", () => {
  const jar = { get: vi.fn() };

  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    nextHeadersMock.cookies.mockResolvedValue(jar);
    sessionStateMock.handleRefreshFailure.mockReturnValue(null);
    jar.get.mockReturnValue({ value: "refresh-cookie" });
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards GET list with cursor and page size query", async () => {
    const { GET } = await import("@/app/api/trips/[tripId]/photos/route");
    protectedUpstreamMock.protectedUpstreamCall.mockResolvedValue({
      ok: true,
      data: { next: null, previous: null, results: [] },
      status: 200,
    });

    const response = await GET(buildGetRequest("?cursor=abc&page_size=28") as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(protectedUpstreamMock.protectedUpstreamCall).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/api/trips/${TRIP_ID}/photos`,
        method: "GET",
        query: "cursor=abc&page_size=28",
        authorization: "Bearer access-token",
      }),
    );
    expect(response.status).toBe(200);
  });

  it("returns bare cursors instead of Django's internal next and previous URLs", async () => {
    const { GET } = await import("@/app/api/trips/[tripId]/photos/route");
    protectedUpstreamMock.protectedUpstreamCall.mockResolvedValue({
      ok: true,
      data: {
        next: "http://backend:8000/api/trips/t/photos?cursor=next-page&page_size=28",
        previous: "http://backend:8000/api/trips/t/photos?cursor=prev-page",
        results: [{ id: "photo-1" }],
      },
      status: 200,
    });

    const response = await GET(buildGetRequest() as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    const body = await response.json();
    expect(body).toEqual({
      next: "next-page",
      previous: "prev-page",
      results: [{ id: "photo-1" }],
    });
    expect(JSON.stringify(body)).not.toContain("backend");
  });

  it("forwards repeated files as multipart to Django", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    protectedUpstreamMock.protectedUpstreamCall.mockResolvedValue({
      ok: true,
      data: { photos: [{ id: "photo-1" }] },
      status: 201,
    });
    const formData = new FormData();
    formData.append("review_id", "22222222-2222-4222-8222-222222222222");
    formData.append("actor_id", "33333333-3333-4333-8333-333333333333");
    formData.append("other", "discard");
    formData.append("files", new File(["one"], "one.jpg", { type: "image/jpeg" }));
    formData.append("files", new File(["two"], "two.png", { type: "image/png" }));

    const { signal } = new AbortController();
    const response = await POST(buildPostRequest(formData, signal) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(protectedUpstreamMock.protectedUpstreamCall).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/api/trips/${TRIP_ID}/photos`,
        method: "POST",
        authorization: "Bearer access-token",
        body: expect.any(FormData),
        // Uploads get the browser's 120 s budget instead of the 30 s default.
        timeoutMs: 120_000,
        signal,
      }),
    );
    const { body } = protectedUpstreamMock.protectedUpstreamCall.mock.calls[0][0];
    if (!(body instanceof FormData)) throw new Error("Missing multipart body");
    expect(body.getAll("files")).toHaveLength(2);
    expect(body.get("review_id")).toBe(formData.get("review_id"));
    expect(body.get("actor_id")).toBe(formData.get("actor_id"));
    expect(body.has("other")).toBe(false);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ photos: [{ id: "photo-1" }] });
  });

  it("rejects an unauthenticated upload before reading the body", async () => {
    jar.get.mockReturnValue(undefined);
    const request = buildPostRequestWithHeaders(new Headers({ "Content-Length": "2048" }));
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");

    const response = await POST(request as never, { params: Promise.resolve({ tripId: TRIP_ID }) });

    expect(response.status).toBe(401);
    expect(request.formData).not.toHaveBeenCalled();
    expect(protectedUpstreamMock.protectedUpstreamCall).not.toHaveBeenCalled();
  });

  it("rejects oversized multipart bodies from Content-Length before parsing form data", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const request = buildPostRequestWithHeaders(
      new Headers({
        Authorization: "Bearer access-token",
          "Content-Length": String(202 * 1024 * 1024),
      }),
    );

    const response = await POST(request as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(request.formData).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      detail: "Upload body is too large. Upload at most 50 MiB of photos at a time.",
      error_code: "UPLOAD_TOO_LARGE",
    });
  });

  it("rejects multipart bodies above the backend 50 MiB total upload limit", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const request = buildPostRequestWithHeaders(
      new Headers({
        Authorization: "Bearer access-token",
        "Content-Length": String(52 * 1024 * 1024),
      }),
    );

    const response = await POST(request as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(request.formData).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(protectedUpstreamMock.protectedUpstreamCall).not.toHaveBeenCalled();
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      detail: "Upload body is too large. Upload at most 50 MiB of photos at a time.",
      error_code: "UPLOAD_TOO_LARGE",
    });
  });

  it("requires a Content-Length and does not buffer a body without one", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const request = buildPostRequestWithHeaders(
      new Headers({ Authorization: "Bearer access-token" }),
    );

    const response = await POST(request as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(request.formData).not.toHaveBeenCalled();
    expect(protectedUpstreamMock.protectedUpstreamCall).not.toHaveBeenCalled();
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      detail: "Expected a multipart upload with a content length.",
      error_code: "CONTENT_LENGTH_REQUIRED",
    });
  });

  it.each(["abc", "-5", "0", "1e9"])(
    "rejects an unusable Content-Length %s before parsing",
    async (value) => {
      const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
      const request = buildPostRequestWithHeaders(
        new Headers({ Authorization: "Bearer access-token", "Content-Length": value }),
      );

      const response = await POST(request as never, {
        params: Promise.resolve({ tripId: TRIP_ID }),
      });

      expect(request.formData).not.toHaveBeenCalled();
      expect(response.status).toBe(400);
    },
  );

  it("rejects no-file uploads before forwarding", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");

    const response = await POST(buildPostRequest(new FormData()) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      detail: "Select at least one photo to upload.",
      error_code: "NO_FILES",
    });
  });

  it("rejects oversized files before forwarding", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const formData = new FormData();
    formData.append(
      "files",
      new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.jpg", {
        type: "image/jpeg",
      }),
    );

    const response = await POST(buildPostRequest(formData) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(response.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      detail: "Photo exceeds 10 MiB limit.",
      error_code: "PHOTO_TOO_LARGE",
    });
  });

  it("rejects SVG and unsupported files before forwarding", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const formData = new FormData();
    formData.append("files", new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" }));

    const response = await POST(buildPostRequest(formData) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(response.status).toBe(415);
    expect(fetch).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      detail: "Unsupported image format. Use JPEG, PNG, or WebP.",
      error_code: "UNSUPPORTED_IMAGE_TYPE",
    });
  });

  it("rejects raw HEIC as a generic unsupported type (UI converts HEIC before upload)", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    const formData = new FormData();
    formData.append("files", new File(["heic"], "photo.heic", { type: "image/heic" }));

    const response = await POST(buildPostRequest(formData) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(response.status).toBe(415);
    expect(fetch).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({
      detail: "Unsupported image format. Use JPEG, PNG, or WebP.",
      error_code: "UNSUPPORTED_IMAGE_TYPE",
    });
  });

  it("allows empty or generic file MIME types so backend magic-byte validation remains authoritative", async () => {
    const { POST } = await import("@/app/api/trips/[tripId]/photos/route");
    protectedUpstreamMock.protectedUpstreamCall.mockResolvedValue({
      ok: true,
      data: { photos: [{ id: "photo-1" }] },
      status: 201,
    });
    const formData = new FormData();
    formData.append("files", new File(["jpeg-bytes"], "photo.jpg", { type: "" }));
    formData.append(
      "files",
      new File(["webp-bytes"], "photo.webp", { type: "application/octet-stream" }),
    );

    const response = await POST(buildPostRequest(formData) as never, {
      params: Promise.resolve({ tripId: TRIP_ID }),
    });

    expect(protectedUpstreamMock.protectedUpstreamCall).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(201);
  });
});
