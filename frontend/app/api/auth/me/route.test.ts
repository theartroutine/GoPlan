import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const jar = vi.hoisted(() => ({
  get: (name: string) => (store.has(name) ? { value: store.get(name) } : undefined),
  set: (name: string, value: string) => void store.set(name, value),
  delete: (name: string) => void store.delete(name),
}));
const refreshMock = vi.hoisted(() => ({ refreshWithSingleFlight: vi.fn() }));
const upstreamMock = vi.hoisted(() => ({ callAuthUpstream: vi.fn() }));

vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://api.example.com" }));
vi.mock("next/headers", () => ({ cookies: async () => jar, headers: async () => new Headers() }));
vi.mock("@/app/api/auth/_lib/refresh", () => refreshMock);
vi.mock("@/app/api/auth/_lib/upstream", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/auth/_lib/upstream")>()),
  callAuthUpstream: upstreamMock.callAuthUpstream,
}));

import { GET } from "@/app/api/auth/me/route";

describe("GET /api/auth/me", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    store.clear();
    store.set("refresh_token", "old-refresh");
    refreshMock.refreshWithSingleFlight.mockResolvedValue({
      kind: "success",
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  // The refresh call has already revoked the old token, so dropping the new one
  // here signs the user out on the client's next retry.
  it.each([
    ["a network error", { kind: "network_error", detail: "down" }, 503],
    ["a server error", { kind: "response", ok: false, status: 500, data: {} }, 500],
    ["a rate limit", { kind: "response", ok: false, status: 429, data: { detail: "Slow down" } }, 429],
  ])("keeps the rotated refresh token after %s", async (_label, upstream, status) => {
    upstreamMock.callAuthUpstream.mockResolvedValue(upstream);

    const response = await GET();

    expect(response?.status).toBe(status);
    expect(store.get("refresh_token")).toBe("new-refresh");
  });

  it("still ends the session when Django rejects the new access token", async () => {
    upstreamMock.callAuthUpstream.mockResolvedValue({ kind: "response", ok: false, status: 401, data: {} });

    const response = await GET();

    expect(response?.status).toBe(401);
    expect(store.has("refresh_token")).toBe(false);
  });
});
