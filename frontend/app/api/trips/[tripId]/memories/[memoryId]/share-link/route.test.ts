import { beforeEach, describe, expect, it, vi } from "vitest";

const protectedUpstreamMock = vi.hoisted(() => ({
  buildProtectedResponse: vi.fn(
    (data: unknown, refreshedAccessToken?: string, status = 200) => {
      const response = Response.json(data, { status });
      if (refreshedAccessToken) response.headers.set("X-Access-Token", refreshedAccessToken);
      return response;
    },
  ),
  protectedUpstreamCall: vi.fn(),
}));

vi.mock("@/app/api/_lib/protected-upstream", () => protectedUpstreamMock);

const REQUEST = {
  headers: new Headers({ Authorization: "Bearer access-token" }),
};

describe("BFF /api/trips/[tripId]/memories/[memoryId]/share-link", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
  });

  it.each([
    ["POST", "enable", { share: { enabled: true, url: "https://goplan.test/m/share" } }],
    ["DELETE", "disable", { share: { enabled: false, url: null } }],
  ] as const)("forwards %s %s share link", async (method, _action, data) => {
    const route = await import(
      "@/app/api/trips/[tripId]/memories/[memoryId]/share-link/route"
    );
    protectedUpstreamMock.protectedUpstreamCall.mockResolvedValue({
      ok: true,
      data,
      status: 200,
    });

    const response = await route[method](REQUEST as never, {
      params: Promise.resolve({ tripId: "trip 1", memoryId: "memory 1" }),
    });

    expect(protectedUpstreamMock.protectedUpstreamCall).toHaveBeenCalledWith({
      path: "/api/trips/trip%201/memories/memory%201/share-link",
      method,
      authorization: "Bearer access-token",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(data);
  });
});
