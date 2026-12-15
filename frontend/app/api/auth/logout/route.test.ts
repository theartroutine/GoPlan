import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const jar = vi.hoisted(() => ({
  get: (name: string) => (store.has(name) ? { value: store.get(name) } : undefined),
  set: (name: string, value: string) => void store.set(name, value),
  delete: (name: string) => void store.delete(name),
}));

vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://api.example.com" }));
vi.mock("next/headers", () => ({
  cookies: async () => jar,
  headers: async () => new Headers(),
}));

import { POST } from "@/app/api/auth/logout/route";

function logoutRequest(authorization?: string) {
  return new NextRequest("http://localhost/api/auth/logout", {
    method: "POST",
    headers: authorization ? { Authorization: authorization } : {},
  });
}

describe("POST /api/auth/logout", () => {
  beforeEach(() => {
    store.clear();
    store.set("refresh_token", "refresh-to-revoke");
    store.set("refresh_auth_error", "1");
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function expectSessionCleared() {
    expect(store.has("refresh_token")).toBe(false);
    expect(store.has("refresh_auth_error")).toBe(false);
  }

  it("revokes the refresh token at Django and clears the cookies", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ detail: "ok" }));

    const response = await POST(logoutRequest("Bearer access-token"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ detail: "Logout successful." });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://api.example.com/api/auth/logout");
    expect(init?.body).toBe(JSON.stringify({ refresh: "refresh-to-revoke" }));
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access-token");
    expectSessionCleared();
  });

  it.each([
    ["a 500", () => new Response("boom", { status: 500 })],
    ["a 503", () => new Response("{}", { status: 503, headers: { "Retry-After": "30" } })],
    ["a 429", () => Response.json({ detail: "Request was throttled." }, { status: 429 })],
  ])("clears the refresh cookie even when Django answers %s", async (_label, upstream) => {
    vi.mocked(fetch).mockImplementation(async () => upstream());

    const response = await POST(logoutRequest("Bearer access-token"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ detail: "Logout successful." });
    expectSessionCleared();
  });

  it("clears the refresh cookie when Django cannot be reached", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("fetch failed"));

    const response = await POST(logoutRequest("Bearer access-token"));

    expect(response.status).toBe(200);
    expectSessionCleared();
  });

  it("renews an expired access token once and retries the revocation", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ detail: "Token expired." }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access: "fresh-access", refresh: "rotated-refresh" }))
      .mockResolvedValueOnce(Response.json({ detail: "ok" }));

    const response = await POST(logoutRequest("Bearer expired-access"));

    expect(response.status).toBe(200);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      "https://api.example.com/api/auth/logout",
      "https://api.example.com/api/auth/refresh",
      "https://api.example.com/api/auth/logout",
    ]);
    const retry = vi.mocked(fetch).mock.calls[2][1];
    expect(new Headers(retry?.headers).get("Authorization")).toBe("Bearer fresh-access");
    expectSessionCleared();
  });

  it("clears the session even when the retry after renewal also fails", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access: "fresh-access" }))
      .mockRejectedValueOnce(new TypeError("fetch failed"));

    const response = await POST(logoutRequest("Bearer expired-access"));

    expect(response.status).toBe(200);
    expectSessionCleared();
  });

  it("answers 200 without calling Django when there is no refresh cookie", async () => {
    store.clear();

    const response = await POST(logoutRequest());

    expect(response.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });
});
