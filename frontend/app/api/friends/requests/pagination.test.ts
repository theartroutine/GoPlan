import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

import { protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";
import { GET as incoming } from "./incoming/route";
import { GET as outgoing } from "./outgoing/route";

vi.mock("@/app/api/_lib/protected-upstream", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/app/api/_lib/protected-upstream")>(),
  protectedUpstreamCall: vi.fn(),
}));

it.each([["incoming", incoming], ["outgoing", outgoing]] as const)(
  "passes only the opaque next cursor to the %s list and keeps the existing fields",
  async (direction, get) => {
    vi.mocked(protectedUpstreamCall).mockResolvedValueOnce({
      ok: true,
      data: { results: [{ id: "request" }], next: "http://backend/requests?cursor=a%2Bb%3D" },
      status: 200,
    });
    const path = "/api/friends/requests/" + direction;
    const response = await get(new NextRequest("http://localhost" + path + "?cursor=older"));
    expect(protectedUpstreamCall).toHaveBeenCalledWith(expect.objectContaining({ path, query: "cursor=older" }));
    expect(await response.json()).toEqual({ count: 0, results: [{ id: "request" }], next: "a+b=" });
  },
);
