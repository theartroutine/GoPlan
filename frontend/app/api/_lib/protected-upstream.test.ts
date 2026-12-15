import { beforeEach, describe, expect, it, vi } from "vitest";

const nextHeadersMock = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));

const refreshMock = vi.hoisted(() => ({
  refreshWithSingleFlight: vi.fn(),
}));

const sessionStateMock = vi.hoisted(() => ({
  HARD_AUTH_ERROR_CODE: "hard_auth_failed",
  REFRESH_COOKIE_NAME: "refresh_token",
  clearRefreshAuthErrorMarker: vi.fn(),
  clearRefreshSession: vi.fn(),
  handleRefreshFailure: vi.fn(),
  setNoStoreHeaders: vi.fn((response: Response) => {
    response.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, private",
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");
    return response;
  }),
  setRefreshToken: vi.fn(),
}));

const upstreamMock = vi.hoisted(() => ({
  callAuthUpstream: vi.fn(),
  extractDetail: vi.fn((_value: unknown, fallback: string) => fallback),
  normalizeErrorPayload: vi.fn((value: unknown, fallback: string) => {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value;
    }
    return { detail: fallback };
  }),
}));

vi.mock("next/headers", () => nextHeadersMock);
vi.mock("@/app/api/auth/_lib/refresh", () => refreshMock);
vi.mock("@/app/api/auth/_lib/session-state", () => sessionStateMock);
vi.mock("@/app/api/auth/_lib/upstream", () => upstreamMock);

describe("protectedUpstreamCall", () => {
  const jar = {
    get: vi.fn(),
  };

  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    nextHeadersMock.cookies.mockResolvedValue(jar);
    nextHeadersMock.headers.mockResolvedValue(new Headers());
    sessionStateMock.handleRefreshFailure.mockReturnValue(null);
    jar.get.mockReturnValue(undefined);
  });

  it("preserves Retry-After when upstream throttles protected requests", async () => {
    const { protectedUpstreamCall } = await import(
      "@/app/api/_lib/protected-upstream"
    );

    upstreamMock.callAuthUpstream.mockResolvedValueOnce({
      kind: "response",
      ok: false,
      status: 429,
      data: { detail: "Request was throttled.", error_code: "THROTTLED" },
      headers: new Headers({ "Retry-After": "17" }),
    });

    const result = await protectedUpstreamCall({
      path: "/api/trips/11111111-1111-1111-1111-111111111111/chat/messages",
      method: "POST",
      body: JSON.stringify({ content: "hi" }),
      authorization: "Bearer access-token",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(429);
      expect(result.response.headers.get("Retry-After")).toBe("17");
      await expect(result.response.json()).resolves.toEqual({
        detail: "Request was throttled.",
        error_code: "THROTTLED",
      });
    }
  });

  it("returns 504 with the timeout detail when Django is too slow", async () => {
    const { protectedUpstreamCall } = await import(
      "@/app/api/_lib/protected-upstream"
    );

    upstreamMock.callAuthUpstream.mockResolvedValueOnce({
      kind: "timeout",
      detail: "The server took too long to respond.",
    });

    const result = await protectedUpstreamCall({
      path: "/api/trips/",
      method: "POST",
      body: JSON.stringify({ name: "Ha Long" }),
      authorization: "Bearer access-token",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(504);
      await expect(result.response.json()).resolves.toEqual({
        detail: "The server took too long to respond.",
      });
    }
  });

  it("forwards the client signal and timeout to both upstream attempts", async () => {
    const { protectedUpstreamCall } = await import(
      "@/app/api/_lib/protected-upstream"
    );
    const { signal } = new AbortController();

    jar.get.mockReturnValue({ value: "refresh-token" });
    upstreamMock.callAuthUpstream
      .mockResolvedValueOnce({ kind: "response", ok: false, status: 401, data: {} })
      .mockResolvedValueOnce({ kind: "response", ok: true, status: 201, data: { id: 1 } });
    refreshMock.refreshWithSingleFlight.mockResolvedValueOnce({
      kind: "success",
      accessToken: "fresh-access-token",
      refreshToken: "rotated-refresh-token",
    });

    const result = await protectedUpstreamCall({
      path: "/api/trips/11111111-1111-1111-1111-111111111111/photos",
      method: "POST",
      authorization: "Bearer stale-access-token",
      signal,
      timeoutMs: 120_000,
    });

    expect(result).toMatchObject({ ok: true, status: 201 });
    expect(upstreamMock.callAuthUpstream).toHaveBeenCalledTimes(2);
    for (const [, init, , options] of upstreamMock.callAuthUpstream.mock.calls) {
      expect(init.signal).toBe(signal);
      expect(options).toEqual({ timeoutMs: 120_000 });
    }
    // The shared refresh must not be cancelled by one client's abort.
    expect(refreshMock.refreshWithSingleFlight).toHaveBeenCalledWith(
      "refresh-token",
      expect.any(Headers),
    );
  });

  it("marks refreshed access-token responses as no-store", async () => {
    const { buildProtectedResponse } = await import(
      "@/app/api/_lib/protected-upstream"
    );

    const response = buildProtectedResponse(
      { ok: true },
      "fresh-access-token",
    );

    expect(response.headers.get("X-Access-Token")).toBe("fresh-access-token");
    expect(response.headers.get("Cache-Control")).toBe(
      "no-store, no-cache, must-revalidate, private",
    );
    expect(response.headers.get("Pragma")).toBe("no-cache");
    expect(response.headers.get("Expires")).toBe("0");
  });

  it("rejects unsafe encoded path delimiters before calling upstream", async () => {
    const { protectedUpstreamCall } = await import(
      "@/app/api/_lib/protected-upstream"
    );

    const result = await protectedUpstreamCall({
      path: "/api/trips/11111111-1111-1111-1111-111111111111%2fmembers",
      method: "GET",
      authorization: "Bearer access-token",
    });

    expect(upstreamMock.callAuthUpstream).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      await expect(result.response.json()).resolves.toEqual({
        detail: "Invalid route parameter.",
        error_code: "INVALID_ROUTE_PARAMETER",
      });
    }
  });
});
