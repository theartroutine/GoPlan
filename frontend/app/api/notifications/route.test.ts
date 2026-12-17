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

import { GET as listNotifications } from "@/app/api/notifications/route";
import { GET as unreadCount } from "@/app/api/notifications/unread-count/route";
import { GET as notificationDetail } from "@/app/api/notifications/[id]/route";

function authed(path: string) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { Authorization: "Bearer access-token" },
  });
}

function upstreamError(status: number, body: object, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("notifications BFF routes", () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("GET /api/notifications", () => {
    it("renames Django's page URLs to bare next_cursor and previous_cursor", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({
          next: "http://backend:8000/api/notifications/?cursor=next-page",
          previous: "http://backend:8000/api/notifications/?cursor=prev-page",
          results: [{ id: "note-1", is_read: false }],
        }),
      );

      const response = await listNotifications(authed("/api/notifications?cursor=current"));

      const [url] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.example.com/api/notifications/?cursor=current");
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toEqual({
        results: [{ id: "note-1", is_read: false }],
        next_cursor: "next-page",
        previous_cursor: "prev-page",
      });
      expect(JSON.stringify(body)).not.toContain("http");
    });

    it("returns null cursors on the last page", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ next: null, previous: null, results: [] }),
      );

      const response = await listNotifications(authed("/api/notifications"));

      await expect(response.json()).resolves.toEqual({
        results: [],
        next_cursor: null,
        previous_cursor: null,
      });
    });

    it("keeps a 401 when the access token is rejected and no session can renew it", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(upstreamError(401, { detail: "Token expired." }));

      const response = await listNotifications(authed("/api/notifications"));

      expect(response.status).toBe(401);
    });

    it("keeps Django's 404 for an unknown cursor page", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(404, { detail: "Invalid cursor." }),
      );

      const response = await listNotifications(authed("/api/notifications?cursor=stale"));

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ detail: "Invalid cursor." });
    });

    it("forwards Retry-After on a 429", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(429, { detail: "Request was throttled." }, { "Retry-After": "12" }),
      );

      const response = await listNotifications(authed("/api/notifications"));

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("12");
    });
  });

  describe("GET /api/notifications/unread-count", () => {
    it("passes Django's count through unchanged", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ unread_count: 3 }));

      const response = await unreadCount(authed("/api/notifications/unread-count"));

      const [url] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.example.com/api/notifications/unread-count");
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ unread_count: 3 });
    });

    it("forwards Retry-After on a 429", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        upstreamError(429, { detail: "Request was throttled." }, { "Retry-After": "5" }),
      );

      const response = await unreadCount(authed("/api/notifications/unread-count"));

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("5");
    });
  });

  describe("GET /api/notifications/[id]", () => {
    const context = (id: string) => ({ params: Promise.resolve({ id }) });

    it("passes one notification with its resolved invitation status through", async () => {
      const notification = {
        id: "note-1",
        notification_type: "TRIP_INVITATION",
        payload: { invitation_id: "inv-1", invitation_status: "DECLINED" },
        is_read: false,
      };
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(notification));

      const response = await notificationDetail(
        authed("/api/notifications/note-1"),
        context("note-1"),
      );

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.example.com/api/notifications/note-1");
      expect(init?.method).toBe("GET");
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(notification);
    });

    it("rejects an id that would reach another upstream path", async () => {
      const response = await notificationDetail(
        authed("/api/notifications/x"),
        context("../read-all"),
      );

      expect(response.status).toBe(400);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("keeps Django's 404 for a missing or foreign notification", async () => {
      const body = { detail: "Notification not found.", error_code: "NOTIFICATION_NOT_FOUND" };
      vi.mocked(fetch).mockResolvedValueOnce(upstreamError(404, body));

      const response = await notificationDetail(
        authed("/api/notifications/note-2"),
        context("note-2"),
      );

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual(body);
    });
  });
});
