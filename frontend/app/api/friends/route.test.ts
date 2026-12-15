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

import { GET as listFriends } from "@/app/api/friends/route";
import { GET as listIncoming } from "@/app/api/friends/requests/incoming/route";
import { POST as sendRequest } from "@/app/api/friends/requests/route";

function authed(path: string, init: { method?: string; body?: string } = {}) {
  return new NextRequest(`http://localhost${path}`, {
    ...init,
    headers: { Authorization: "Bearer access-token", "Content-Type": "application/json" },
  });
}

function upstreamError(status: number, body: object, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("friends BFF routes", () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("GET /api/friends", () => {
    it("returns bare cursors and never an internal Django URL", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({
          next: "http://backend:8000/api/friends/?cursor=next-page",
          previous: "http://backend:8000/api/friends/?cursor=prev-page",
          results: [{ id: "friend-1" }],
        }),
      );

      const response = await listFriends(authed("/api/friends?search=an"));

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.example.com/api/friends/?search=an");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access-token");
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toEqual({
        next: "next-page",
        previous: "prev-page",
        results: [{ id: "friend-1" }],
      });
      expect(JSON.stringify(body)).not.toContain("http");
    });

    it("returns null cursors on the last page", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ next: null, previous: null, results: [] }),
      );

      const response = await listFriends(authed("/api/friends"));

      await expect(response.json()).resolves.toEqual({ next: null, previous: null, results: [] });
    });

    it("keeps a 401 when the access token is rejected and no session can renew it", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(upstreamError(401, { detail: "Token expired." }));

      const response = await listFriends(authed("/api/friends"));

      expect(response.status).toBe(401);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("forwards Retry-After on a throttled list", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(429, { detail: "Request was throttled." }, { "Retry-After": "23" }),
      );

      const response = await listFriends(authed("/api/friends"));

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("23");
      await expect(response.json()).resolves.toEqual({ detail: "Request was throttled." });
    });
  });

  describe("GET /api/friends/requests/incoming", () => {
    it("gives the browser only the next cursor and never the previous Django URL", async () => {
      // Django paginates this list by cursor, so its payload has no count.
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({
          next: "http://backend:8000/api/friends/requests/incoming?cursor=more",
          previous: "http://backend:8000/api/friends/requests/incoming?cursor=back",
          results: [{ id: "request-1" }],
        }),
      );

      const response = await listIncoming(authed("/api/friends/requests/incoming"));

      const body = await response.json();
      expect(body).toMatchObject({ next: "more", results: [{ id: "request-1" }] });
      expect(body).not.toHaveProperty("previous");
      expect(JSON.stringify(body)).not.toContain("http");
    });

    it("forwards Retry-After on a 429", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(429, { detail: "Request was throttled." }, { "Retry-After": "9" }),
      );

      const response = await listIncoming(authed("/api/friends/requests/incoming"));

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("9");
    });
  });

  describe("POST /api/friends/requests", () => {
    it("forwards the body as JSON and answers 201 with Django's payload", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ friend_request: { id: "request-1", status: "PENDING" } }, { status: 201 }),
      );
      const payload = JSON.stringify({ identify_tag: "crew#API011" });

      const response = await sendRequest(
        authed("/api/friends/requests", { method: "POST", body: payload }),
      );

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.example.com/api/friends/requests");
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(payload);
      expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toEqual({ friend_request: { id: "request-1", status: "PENDING" } });
    });

    it("keeps Django's 404 and its error_code when the target does not exist", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(404, { detail: "User not found.", error_code: "USER_NOT_FOUND" }),
      );

      const response = await sendRequest(
        authed("/api/friends/requests", { method: "POST", body: JSON.stringify({ identify_tag: "nobody#ZZZ999" }) }),
      );

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({
        detail: "User not found.",
        error_code: "USER_NOT_FOUND",
      });
    });

    it("forwards Retry-After when sending requests is throttled", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(429, { detail: "Request was throttled." }, { "Retry-After": "41" }),
      );

      const response = await sendRequest(
        authed("/api/friends/requests", { method: "POST", body: JSON.stringify({ identify_tag: "crew#API011" }) }),
      );

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("41");
    });
  });
});
