import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://api.example.com" }));
vi.mock("next/headers", () => ({
  cookies: async () => jar,
  headers: async () => new Headers(),
}));

import { jsonErrorResponse } from "@/app/api/_lib/protected-asset-proxy";
import { protectedUpstreamCall } from "@/app/api/_lib/protected-upstream";

function html(status: number, body = "<html>502 Bad Gateway nginx/1.25.3</html>") {
  return new Response(body, { status, headers: { "Content-Type": "text/html" } });
}

async function failureOf(result: Awaited<ReturnType<typeof protectedUpstreamCall>>) {
  if (result.ok) throw new Error("Expected the protected call to fail");
  return { status: result.response.status, body: await result.response.json() };
}

describe("protectedUpstreamCall with non-JSON upstream answers", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function call() {
    return protectedUpstreamCall({
      path: "/api/trips/trip-1/photos",
      method: "GET",
      authorization: "Bearer access-token",
    });
  }

  it("keeps a gateway 502 and words it without claiming authentication is down", async () => {
    vi.mocked(fetch).mockImplementation(async () => html(502));

    const { status, body } = await failureOf(await call());

    expect(status).toBe(502);
    expect(body).toEqual({ detail: "The service is temporarily unavailable. Please try again." });
    expect(JSON.stringify(body)).not.toMatch(/Authentication|nginx/);
  });

  it("maps a plain-text 413 to a neutral too-large message", async () => {
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response("413 Request Entity Too Large", {
          status: 413,
          headers: { "Content-Type": "text/plain" },
        }),
    );

    const { status, body } = await failureOf(await call());

    expect(status).toBe(413);
    expect(body).toEqual({ detail: "The request is too large." });
  });

  it("does not pass a non-JSON 200 to the browser as a success", async () => {
    vi.mocked(fetch).mockImplementation(async () => html(200, "<html>captive portal</html>"));

    const { status, body } = await failureOf(await call());

    expect(status).toBe(502);
    expect(JSON.stringify(body)).not.toContain("portal");
  });
});

describe("jsonErrorResponse", () => {
  it("never reflects a non-JSON upstream body and keeps the status", async () => {
    const response = await jsonErrorResponse(html(504, "upstream timed out: db-7.internal"), "Fallback.");

    expect(response.status).toBe(504);
    await expect(response.json()).resolves.toEqual({
      detail: "The service is temporarily unavailable. Please try again.",
    });
  });

  it("keeps JSON error bodies and Retry-After", async () => {
    const response = await jsonErrorResponse(
      new Response(JSON.stringify({ detail: "Throttled.", error_code: "THROTTLED" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "15" },
      }),
      "Fallback.",
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("15");
    await expect(response.json()).resolves.toEqual({ detail: "Throttled.", error_code: "THROTTLED" });
  });

  it("uses the route fallback for an empty body", async () => {
    const response = await jsonErrorResponse(new Response(null, { status: 404 }), "Photo not found.");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ detail: "Photo not found." });
  });
});
