import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./[documentId]/original/route";
import { POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://django.test" }));

const tripId = "4f0d1f55-20e7-44da-bde9-aa7d5d4dfdee";
const documentId = "6eef9e7a-50c1-4a46-bf2e-80b282ec50d6";
const context = { params: Promise.resolve({ tripId, documentId }) };
const url = "https://web.test/api/trips/ignored";
const headers = { Authorization: "Bearer fixture" };

afterEach(() => { vi.restoreAllMocks(); });

it("rejects unknown paths, anonymous reads and oversize bodies before forwarding", async () => {
  const upstream = vi.spyOn(globalThis, "fetch");
  const response = await GET(new NextRequest(url), context);
  expect(response.status).toBe(401);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect((await GET(new NextRequest(url, { headers }), {
    params: Promise.resolve({ tripId, documentId: "../photos" }),
  })).status).toBe(400);
  expect((await POST(new NextRequest(url, {
    method: "POST", headers: { ...headers, "Content-Length": String(11 << 20) },
  }), context)).status).toBe(413);
  expect(upstream).not.toHaveBeenCalled();
});

it("streams only bounded attachments and never forwards a public cache policy", async () => {
  const upstream = vi.spyOn(globalThis, "fetch");
  const request = new NextRequest(url, { headers });
  const asset = (type: string) => new Response("test", { headers: {
    "Content-Type": type, "Content-Disposition": "attachment; filename=test.pdf",
    "Content-Length": "4", "Cache-Control": "public", "Set-Cookie": "unexpected=true",
  } });
  upstream.mockResolvedValueOnce(asset("text/html"));
  expect((await GET(request, context)).status).toBe(502);
  upstream.mockResolvedValueOnce(asset("application/pdf"));
  const response = await GET(request, context);
  expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.has("Set-Cookie")).toBe(false);
  expect(await response.text()).toBe("test");
  expect(upstream).toHaveBeenCalledWith(
    `https://django.test/api/trips/${tripId}/documents/${documentId}/original`,
    expect.objectContaining({ cache: "no-store", headers }),
  );
});
