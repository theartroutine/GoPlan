import { NextRequest, NextResponse } from "next/server";
import { expect, it, vi } from "vitest";

import { protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { GET } from "./route";

vi.mock("@/app/api/_lib/protected-upstream", async (load) => ({
  ...await load<typeof import("@/app/api/_lib/protected-upstream")>(),
  protectedUpstreamCall: vi.fn(),
}));

it("uses the session only and preserves private responses, refresh and denial", async () => {
  const request = new NextRequest("http://localhost/api/trips/next-action?user_id=another", {
    headers: { Authorization: "Bearer fixture" },
  });
  vi.mocked(protectedUpstreamCall)
    .mockResolvedValueOnce({ ok: true, data: { action: null }, status: 200, refreshedAccessToken: "renewed" })
    .mockResolvedValueOnce({ ok: false, response: NextResponse.json({}, { status: 403 }) });
  const success = await GET(request);
  expect(protectedUpstreamCall).toHaveBeenCalledWith({
    method: "GET", authorization: "Bearer fixture", path: "/api/trips/next-action",
    signal: request.signal,
  });
  expect(success.headers.get("Cache-Control")).toContain("no-store");
  expect(success.headers.get("X-Access-Token")).toBe("renewed");
  expect(await success.json()).toEqual({ action: null });
  const denied = await GET(request);
  expect(denied.status).toBe(403);
  expect(denied.headers.get("Cache-Control")).toContain("no-store");
});
