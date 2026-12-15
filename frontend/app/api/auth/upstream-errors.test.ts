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

import { POST as login } from "@/app/api/auth/login/route";
import { GET as me } from "@/app/api/auth/me/route";
import { POST as passwordResetConfirm } from "@/app/api/auth/password-reset/confirm/route";
import { POST as passwordResetRequest } from "@/app/api/auth/password-reset/request/route";
import { POST as refresh } from "@/app/api/auth/refresh/route";
import { POST as register } from "@/app/api/auth/register/route";
import { POST as resendVerification } from "@/app/api/auth/resend-verification/route";
import { POST as verifyEmail } from "@/app/api/auth/verify-email/route";

function jsonPost(path: string, body: unknown = {}) {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function throttled(status = 429) {
  return new Response(JSON.stringify({ detail: "Request was throttled." }), {
    status,
    headers: { "Content-Type": "application/json", "Retry-After": "30" },
  });
}

const POST_ROUTES: Array<[string, string, (request: NextRequest) => Promise<Response | undefined>]> = [
  ["login", "/api/auth/login", login],
  ["register", "/api/auth/register", register],
  ["password-reset/request", "/api/auth/password-reset/request", passwordResetRequest],
  ["password-reset/confirm", "/api/auth/password-reset/confirm", passwordResetConfirm],
  ["resend-verification", "/api/auth/resend-verification", resendVerification],
  ["verify-email", "/api/auth/verify-email", verifyEmail],
];

describe("auth BFF upstream failures", () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each(POST_ROUTES)("POST %s", (_name, path, handler) => {
    it.each([429, 503])("forwards Retry-After on a %i", async (status) => {
      vi.mocked(fetch).mockImplementation(async () => throttled(status));

      const response = await handler(jsonPost(path));

      expect(response?.status).toBe(status);
      expect(response?.headers.get("Retry-After")).toBe("30");
      await expect(response?.json()).resolves.toEqual({ detail: "Request was throttled." });
    });

    it("keeps the status of a non-JSON gateway page and never reflects it", async () => {
      vi.mocked(fetch).mockImplementation(
        async () =>
          new Response("<html>502 Bad Gateway nginx/1.25</html>", {
            status: 502,
            headers: { "Content-Type": "text/html" },
          }),
      );

      const response = await handler(jsonPost(path));

      expect(response?.status).toBe(502);
      const body = await response?.json();
      expect(body).toEqual({ detail: "Authentication service is temporarily unavailable." });
    });
  });

  describe("GET me", () => {
    beforeEach(() => {
      store.set("refresh_token", "refresh-me");
    });

    it("forwards Retry-After when Django throttles the user lookup", async () => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ access: "access", refresh: "refresh-2" }))
        .mockResolvedValueOnce(throttled());

      const response = await me();

      expect(response?.status).toBe(429);
      expect(response?.headers.get("Retry-After")).toBe("30");
    });

    it("forwards Retry-After when the token refresh itself is throttled", async () => {
      store.set("refresh_token", "refresh-throttled-me");
      vi.mocked(fetch).mockImplementation(async () => throttled());

      const response = await me();

      expect(response?.status).toBe(429);
      expect(response?.headers.get("Retry-After")).toBe("30");
    });
  });

  describe("POST refresh", () => {
    it("forwards Retry-After when Django throttles or is unavailable", async () => {
      store.set("refresh_token", "refresh-throttled-refresh");
      vi.mocked(fetch).mockImplementation(async () => throttled(503));

      const response = await refresh();

      expect(response?.status).toBe(503);
      expect(response?.headers.get("Retry-After")).toBe("30");
    });
  });
});
