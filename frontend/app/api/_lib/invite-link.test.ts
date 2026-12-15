import { NextRequest, NextResponse } from "next/server";
import { expect, it, vi } from "vitest";

import { protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { POST } from "@/app/api/invitations/link/route";

vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "http://localhost:8000" }));
vi.mock("@/app/api/_lib/protected-upstream", async importOriginal => {
  const actual = await importOriginal<typeof import("@/app/api/_lib/protected-upstream")>();
  return { ...actual, protectedUpstreamCall: vi.fn() };
});

it("keeps the invitation in a JSON body and never caches a refreshed or rejected response", async () => {
  const body = JSON.stringify({ action: "preview", credential: "fixture" });
  const request = () => new NextRequest("https://example.test/api/invitations/link", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer fixture" }, body,
  });
  vi.mocked(protectedUpstreamCall).mockResolvedValueOnce({
    ok: true, data: { name: "Lake" }, status: 200, refreshedAccessToken: "fresh",
  }).mockResolvedValueOnce({ ok: false, response: NextResponse.json({}, { status: 404 }) });
  const success = await POST(request());
  expect(protectedUpstreamCall).toHaveBeenCalledWith({
    path: "/api/invitations/link", method: "POST", authorization: "Bearer fixture", body,
    signal: expect.any(AbortSignal),
  });
  expect(success.headers.get("X-Access-Token")).toBe("fresh");
  expect(success.headers.get("Cache-Control")).toContain("no-store");
  const failure = await POST(request());
  expect(failure.status).toBe(404);
  expect(failure.headers.get("Cache-Control")).toContain("no-store");
});

it("rejects simple cross-origin form submissions before auth refresh", async () => {
  const response = await POST(new NextRequest("https://example.test/api/invitations/link", {
    method: "POST", body: "{}", headers: { "content-type": "text/plain" },
  }));
  expect(response.status).toBe(415);
});
