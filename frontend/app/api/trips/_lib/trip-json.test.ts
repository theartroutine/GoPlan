import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as cancel from "../[tripId]/cancel/route";
import * as decision from "../[tripId]/expense-proposals/[proposalId]/decision/route";
import * as proposals from "../[tripId]/expense-proposals/route";
import * as scans from "../[tripId]/receipt-scans/route";
import * as contribution from "../[tripId]/expenses/[expenseId]/contributions/[userId]/route";
import * as expense from "../[tripId]/expenses/[expenseId]/route";
import * as expenses from "../[tripId]/expenses/route";
import * as cancelInvitation from "../[tripId]/invitations/[invitationId]/cancel/route";
import * as friends from "../[tripId]/invitations/invitable-friends/route";
import * as invitations from "../[tripId]/invitations/route";
import * as leave from "../[tripId]/leave/route";
import * as member from "../[tripId]/members/[userId]/route";
import * as trip from "../[tripId]/route";
import * as finalize from "../[tripId]/settlement/finalize/route";
import * as reopen from "../[tripId]/settlement/reopen/route";
import * as received from "../[tripId]/settlement/transfers/[transferId]/received/route";
import * as sent from "../[tripId]/settlement/transfers/[transferId]/sent/route";
import * as start from "../[tripId]/start/route";
import * as activity from "../[tripId]/timeline/activities/[activityId]/route";
import * as activityStatus from "../[tripId]/timeline/activities/[activityId]/status/route";
import * as customType from "../[tripId]/timeline/custom-types/[typeId]/route";
import * as customTypes from "../[tripId]/timeline/custom-types/route";
import * as timeline from "../[tripId]/timeline/route";
import * as activities from "../[tripId]/timeline/sections/[sectionId]/activities/route";
import * as section from "../[tripId]/timeline/sections/[sectionId]/route";
import * as sections from "../[tripId]/timeline/sections/route";

const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => jar, headers: async () => new Headers() }));
vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://django.test" }));

const ids = {
  tripId: "t %", userId: "u?", expenseId: "e+", proposalId: "p#",
  activityId: "a=", sectionId: "s&", typeId: "y ", transferId: "r%", invitationId: "i;",
};
const context = { params: Promise.resolve(ids) };
const base = "https://django.test/api/trips/t%20%25";
const raw = '  {"value": "Hà Nội"}\n';

function request(method: string) {
  return new NextRequest("https://web.test/api/trips/ignored?user_id=ignored", {
    method, headers: { Authorization: "Bearer fixture" }, body: method === "GET" ? undefined : raw,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
});
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ["GET", "", trip.GET, 200, false],
  ["PATCH", "", trip.PATCH, 200, true],
  ["POST", "/start", start.POST, 200, true],
  ["POST", "/leave", leave.POST, 200, false],
  ["POST", "/cancel", cancel.POST, 200, false],
  ["DELETE", "/members/u%3F", member.DELETE, 200, false],
  ["GET", "/invitations", invitations.GET, 200, false],
  ["POST", "/invitations", invitations.POST, 201, true],
  ["GET", "/invitations/invitable-friends", friends.GET, 200, false],
  ["POST", "/invitations/i%3B/cancel", cancelInvitation.POST, 200, false],
  ["GET", "/expense-proposals", proposals.GET, 200, false],
  ["POST", "/expense-proposals", proposals.POST, 201, true],
  ["POST", "/receipt-scans", scans.POST, 200, true],
  ["POST", "/expense-proposals/p%23/decision", decision.POST, 200, true],
  ["POST", "/expenses", expenses.POST, 201, true],
  ["GET", "/expenses/e%2B", expense.GET, 200, false],
  ["PATCH", "/expenses/e%2B", expense.PATCH, 200, true],
  ["DELETE", "/expenses/e%2B", expense.DELETE, 204, false],
  ["PATCH", "/expenses/e%2B/contributions/u%3F", contribution.PATCH, 200, true],
  ["POST", "/settlement/finalize", finalize.POST, 200, true],
  ["POST", "/settlement/reopen", reopen.POST, 200, false],
  ["POST", "/settlement/transfers/r%25/received", received.POST, 200, false],
  ["POST", "/settlement/transfers/r%25/sent", sent.POST, 200, false],
  ["GET", "/timeline", timeline.GET, 200, false],
  ["POST", "/timeline/sections", sections.POST, 201, true],
  ["PATCH", "/timeline/sections/s%26", section.PATCH, 200, true],
  ["DELETE", "/timeline/sections/s%26", section.DELETE, 200, false],
  ["POST", "/timeline/sections/s%26/activities", activities.POST, 201, true],
  ["PATCH", "/timeline/activities/a%3D", activity.PATCH, 200, true],
  ["DELETE", "/timeline/activities/a%3D", activity.DELETE, 200, false],
  ["POST", "/timeline/activities/a%3D/status", activityStatus.POST, 200, true],
  ["POST", "/timeline/custom-types", customTypes.POST, 201, true],
  ["PATCH", "/timeline/custom-types/y%20", customType.PATCH, 200, true],
  ["DELETE", "/timeline/custom-types/y%20", customType.DELETE, 200, false],
] as const)("forwards %s /trips/:tripId%s", async (method, suffix, handler, status, readsBody) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }));
  const input = request(method);
  const response = await handler(input, context);
  expect(input.bodyUsed).toBe(readsBody);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(base + suffix, {
    method,
    headers: { Authorization: "Bearer fixture", ...(readsBody && { "Content-Type": "application/json" }) },
    body: readsBody ? raw : undefined,
    signal: expect.any(AbortSignal),
  });
  expect(response.status).toBe(status);
  expect(response.headers.has("X-Access-Token")).toBe(false);
  if (status === 204) expect(response.body).toBeNull();
  else expect(await response.json()).toEqual({ ok: true });
});

it.each([
  ["/start", start.POST],
  ["/settlement/finalize", finalize.POST],
] as const)("forwards POST /trips/:tripId%s without a body for older callers", async (suffix, handler) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }));
  const input = new NextRequest("https://web.test/api/trips/ignored", {
    method: "POST", headers: { Authorization: "Bearer fixture" },
  });
  const response = await handler(input, context);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(base + suffix, {
    method: "POST", headers: { Authorization: "Bearer fixture" }, body: undefined, signal: expect.any(AbortSignal),
  });
  expect(response.status).toBe(200);
});

it("forwards the dashboard page query, validator and cursor without the backend URL", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(
    { summary: { total_amount: "10" }, expenses: [], next: "https://django.test/api/trips/t/expenses?cursor=abc%3D&limit=50" },
    { headers: { ETag: '"v1"', "Cache-Control": "private, no-store" } },
  ));
  const input = new NextRequest(
    "https://web.test/api/trips/ignored?user_id=ignored&cursor=c1&limit=50&filter=missing&q=Hu%E1%BA%BF",
    { headers: { Authorization: "Bearer fixture", "If-None-Match": '"v0"' } },
  );
  const response = await expenses.GET(input, context);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `${base}/expenses?cursor=c1&limit=50&filter=missing&q=Hu%E1%BA%BF`,
    {
      method: "GET",
      headers: { "If-None-Match": '"v0"', Authorization: "Bearer fixture" },
      body: undefined,
      signal: expect.any(AbortSignal),
    },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("ETag")).toBe('"v1"');
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ summary: { total_amount: "10" }, expenses: [], next_cursor: "abc=" });
});

it("passes an unchanged dashboard through as 304 with no body", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
  const input = new NextRequest("https://web.test/api/trips/ignored", {
    headers: { Authorization: "Bearer fixture", "If-None-Match": '"v1"' },
  });
  const response = await expenses.GET(input, context);
  expect(response.status).toBe(304);
  expect(response.body).toBeNull();
  expect(response.headers.get("ETag")).toBe('"v1"');
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
});

it("revalidates after refreshing the access token and returns the new token on 304", async () => {
  jar.get.mockReturnValue({ value: "old" });
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ refresh: "rotated", access: "new" }))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
  const input = new NextRequest("https://web.test/api/trips/ignored", {
    headers: { Authorization: "Bearer stale", "If-None-Match": '"v1"' },
  });
  const response = await expenses.GET(input, context);
  expect(fetch).toHaveBeenNthCalledWith(3, base + "/expenses", {
    method: "GET", headers: { "If-None-Match": '"v1"', Authorization: "Bearer new" }, body: undefined,
    signal: expect.any(AbortSignal),
  });
  expect(response.status).toBe(304);
  expect(response.headers.get("X-Access-Token")).toBe("new");
});

it("drops an oversized validator instead of forwarding it", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ expenses: [] }));
  const input = new NextRequest("https://web.test/api/trips/ignored", {
    headers: { Authorization: "Bearer fixture", "If-None-Match": `"${"x".repeat(300)}"` },
  });
  await expenses.GET(input, context);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(base + "/expenses", {
    method: "GET", headers: { Authorization: "Bearer fixture" }, body: undefined, signal: expect.any(AbortSignal),
  });
});

it("forwards only the expense version on delete", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
  const version = "2026-12-15T10:00:00.123456+00:00";
  const input = new NextRequest(
    `https://web.test/api/trips/ignored?user_id=ignored&expected_updated_at=${encodeURIComponent(version)}`,
    { method: "DELETE", headers: { Authorization: "Bearer fixture" } },
  );
  const response = await expense.DELETE(input, context);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `${base}/expenses/e%2B?expected_updated_at=${encodeURIComponent(version)}`,
    { method: "DELETE", headers: { Authorization: "Bearer fixture" }, body: undefined, signal: expect.any(AbortSignal) },
  );
  expect(response.status).toBe(204);
});

it("retries with the same text and rotates the cookie after a 401", async () => {
  jar.get.mockReturnValue({ value: "old" });
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ refresh: "rotated", access: "new" }))
    .mockResolvedValueOnce(Response.json({ id: 1 }));
  const response = await expenses.POST(request("POST"), context);
  expect(fetch).toHaveBeenNthCalledWith(3, base + "/expenses", {
    method: "POST", headers: { Authorization: "Bearer new", "Content-Type": "application/json" }, body: raw,
    signal: expect.any(AbortSignal),
  });
  expect(jar.set).toHaveBeenCalledWith("refresh_token", "rotated", expect.objectContaining({ httpOnly: true }));
  expect(response.status).toBe(201);
  expect(response.headers.get("X-Access-Token")).toBe("new");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toEqual({ id: 1 });
});

it("preserves throttling errors and the retry delay even on a no-content route", async () => {
  const error = { detail: "Slow down", error_code: "THROTTLED" };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(error, { status: 429, headers: { "Retry-After": "12" } }));
  const response = await expense.DELETE(request("DELETE"), context);
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("12");
  expect(await response.json()).toEqual(error);
});

it.each(["../other", "..", "u\\other"])("rejects unsafe IDs before forwarding %s", async (userId) => {
  const response = await member.DELETE(request("DELETE"), { params: Promise.resolve({ ...ids, userId }) });
  expect(response.status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["../../leave", ".."])("rejects an unsafe invitation ID before cancelling %s", async (invitationId) => {
  const response = await cancelInvitation.POST(request("POST"), { params: Promise.resolve({ ...ids, invitationId }) });
  expect(response.status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it("passes a conflict from Django through unchanged", async () => {
  const error = { detail: "This invitation is no longer pending.", error_code: "INVITATION_ERROR" };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(error, { status: 409 }));
  const response = await cancelInvitation.POST(request("POST"), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual(error);
});
