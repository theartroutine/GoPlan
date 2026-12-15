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

import { POST } from "@/app/api/auth/refresh/route";

function upstream(status: number, body: object, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("POST /api/auth/refresh", () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers 401 without calling Django when there is no refresh cookie", async () => {
    const response = await POST();

    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toEqual({ detail: "No refresh token." });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns only the access token, stores the rotated refresh token and disables caching", async () => {
    store.set("refresh_token", "refresh-ok");
    store.set("refresh_auth_error", "1");
    vi.mocked(fetch).mockResolvedValueOnce(
      upstream(200, { access: "new-access", refresh: "rotated-refresh" }),
    );

    const response = await POST();

    expect(response?.status).toBe(200);
    const body = await response?.json();
    expect(body).toEqual({ access_token: "new-access" });
    expect(JSON.stringify(body)).not.toContain("rotated-refresh");
    expect(response?.headers.get("Cache-Control")).toContain("no-store");
    expect(store.get("refresh_token")).toBe("rotated-refresh");
    expect(store.has("refresh_auth_error")).toBe(false);
  });

  it.each([429, 503])(
    "keeps the status and Retry-After on a transient upstream %i and leaves the session intact",
    async (status) => {
      store.set("refresh_token", `refresh-transient-${status}`);
      vi.mocked(fetch).mockResolvedValueOnce(
        upstream(status, { detail: "Try again later." }, { "Retry-After": "27" }),
      );

      const response = await POST();

      expect(response?.status).toBe(status);
      expect(response?.headers.get("Retry-After")).toBe("27");
      await expect(response?.json()).resolves.toEqual({ detail: "Try again later." });
      expect(store.get("refresh_token")).toBe(`refresh-transient-${status}`);
    },
  );

  it("answers 503 when Django cannot be reached and keeps the session", async () => {
    store.set("refresh_token", "refresh-unreachable");
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("fetch failed"));

    const response = await POST();

    expect(response?.status).toBe(503);
    expect(store.get("refresh_token")).toBe("refresh-unreachable");
  });

  it("treats the first rejected refresh token as soft and the second as a hard sign-out", async () => {
    store.set("refresh_token", "refresh-rejected");
    vi.mocked(fetch).mockImplementation(async () => upstream(401, { detail: "Token is invalid." }));

    const first = await POST();

    expect(first?.status).toBe(401);
    await expect(first?.json()).resolves.toMatchObject({ code: "refresh_auth_soft_failed" });
    expect(store.get("refresh_token")).toBe("refresh-rejected");

    const second = await POST();

    expect(second?.status).toBe(401);
    await expect(second?.json()).resolves.toEqual({
      detail: "Session expired.",
      code: "session_expired",
    });
    expect(store.has("refresh_token")).toBe(false);
  });
});
