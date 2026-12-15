import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const upstreamMock = vi.hoisted(() => ({
  callAuthUpstream: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  }),
  headers: async () => new Headers(),
}));

const sessionMock = vi.hoisted(() => ({
  clearRefreshAuthErrorMarker: vi.fn(),
  setRefreshToken: vi.fn(),
}));

vi.mock("@/app/api/auth/_lib/session-state", () => ({
  ...sessionMock,
  setNoStoreHeaders: (response: Response) => {
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
}));

vi.mock("@/app/api/auth/_lib/upstream", () => {
  function asObject(value: unknown) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    return value as Record<string, unknown>;
  }
  function getString(value: unknown, key: string) {
    const objectValue = asObject(value);
    const candidate = objectValue?.[key];
    return typeof candidate === "string" ? candidate : null;
  }
  function getBoolean(value: unknown, key: string) {
    const objectValue = asObject(value);
    const candidate = objectValue?.[key];
    return typeof candidate === "boolean" ? candidate : null;
  }
  return {
    asObject,
    getString,
    getBoolean,
    extractDetail(_value: unknown, fallback: string) {
      return fallback;
    },
    normalizeErrorPayload(value: unknown, fallback: string) {
      return asObject(value) ?? { detail: fallback };
    },
    callAuthUpstream: upstreamMock.callAuthUpstream,
    extractUserPayload(user: Record<string, unknown> | null) {
      return user;
    },
  };
});

const PUBLIC_APP_BASE_URL = "https://app.example.com";
// Behind a tunnel/reverse proxy the Host header can be the internal service
// address, so request.url must never be used as the redirect base.
const INTERNAL_REQUEST_URL = "http://127.0.0.1:3000/api/auth/verify-email";

function buildRequest(query: string) {
  const url = new URL(`${INTERNAL_REQUEST_URL}${query}`);
  return {
    url: url.toString(),
    nextUrl: url,
    headers: new Headers(),
  } as never;
}

describe("GET /api/auth/verify-email", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("NEXT_PUBLIC_APP_BASE_URL", PUBLIC_APP_BASE_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends emailed links to the password page without consuming them", async () => {
    const { GET } = await import("@/app/api/auth/verify-email/route");

    const response = await GET(buildRequest("?token=valid%3Atoken"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `${PUBLIC_APP_BASE_URL}/verify-email?token=valid%3Atoken`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(upstreamMock.callAuthUpstream).not.toHaveBeenCalled();
    expect(sessionMock.setRefreshToken).not.toHaveBeenCalled();
  });

  it("redirects invalid tokens to the public app origin login page", async () => {
    const { GET } = await import("@/app/api/auth/verify-email/route");

    const response = await GET(buildRequest(""));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `${PUBLIC_APP_BASE_URL}/login?verify_error=invalid`,
    );
  });
});

function buildPost(body: unknown) {
  return new Request("http://127.0.0.1:3000/api/auth/verify-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

describe("POST /api/auth/verify-email", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("forwards the token and password and starts the session", async () => {
    const { POST } = await import("@/app/api/auth/verify-email/route");
    upstreamMock.callAuthUpstream.mockResolvedValue({
      kind: "response",
      ok: true,
      status: 200,
      data: {
        user: { id: "user-1", email: "owner@example.com", requires_profile_setup: true },
        tokens: { access: "access-token", refresh: "refresh-token" },
      },
    });

    const response = await POST(buildPost({ token: "t", password: "OwnerPass#2026", extra: "x" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: "user-1", email: "owner@example.com", requires_profile_setup: true },
      access_token: "access-token",
    });
    const [, init] = upstreamMock.callAuthUpstream.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ token: "t", password: "OwnerPass#2026" });
    expect(sessionMock.setRefreshToken).toHaveBeenCalledWith(expect.anything(), "refresh-token");
  });

  it("passes a password mismatch through without a session", async () => {
    const { POST } = await import("@/app/api/auth/verify-email/route");
    upstreamMock.callAuthUpstream.mockResolvedValue({
      kind: "response",
      ok: false,
      status: 400,
      data: { detail: "That password does not match this sign-up.", error_code: "VERIFICATION_PASSWORD_MISMATCH" },
    });

    const response = await POST(buildPost({ token: "t", password: "wrong" }));

    expect(response.status).toBe(400);
    expect((await response.json()).error_code).toBe("VERIFICATION_PASSWORD_MISMATCH");
    expect(sessionMock.setRefreshToken).not.toHaveBeenCalled();
  });
});
