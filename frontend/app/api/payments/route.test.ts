import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

import { protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { GET } from "./route";

vi.mock("@/app/api/_lib/protected-upstream", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/app/api/_lib/protected-upstream")>(),
  protectedUpstreamCall: vi.fn(),
}));

it("forwards only pagination and authorization and keeps payment data private", async () => {
  vi.mocked(protectedUpstreamCall).mockResolvedValueOnce({
    ok: true,
    data: { count: 2, results: [{ id: "transfer" }], next: "http://backend/payments/?offset=1" },
    status: 200,
    refreshedAccessToken: "refreshed",
  });
  const response = await GET(new NextRequest(
    "http://localhost/api/payments?limit=1&offset=0&user_id=other",
    { headers: { Authorization: "Bearer fixture" } },
  ));

  expect(protectedUpstreamCall).toHaveBeenCalledWith({
    method: "GET",
    path: "/api/payments/",
    query: "limit=1&offset=0",
    authorization: "Bearer fixture",
    signal: expect.any(AbortSignal),
  });
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("X-Access-Token")).toBe("refreshed");
  expect(await response.json()).toEqual({ count: 2, results: [{ id: "transfer" }] });
});
