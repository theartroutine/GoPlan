import { mkdtemp } from "node:fs/promises";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./[documentId]/original/route";
import { POST } from "./route";

const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("node:fs/promises", { spy: true });
vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://django.test" }));

const tripId = "4f0d1f55-20e7-44da-bde9-aa7d5d4dfdee";
const documentId = "6eef9e7a-50c1-4a46-bf2e-80b282ec50d6";
const context = { params: Promise.resolve({ tripId, documentId }) };
const url = "https://web.test/api/trips/ignored";
const headers = { Authorization: "Bearer fixture" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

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

it("stages and forwards the multipart share opt-in to Django unchanged", async () => {
  const boundary = "synthetic-boundary";
  const type = `multipart/form-data; boundary=${boundary}`;
  const body = new TextEncoder().encode([
    `--${boundary}`, 'Content-Disposition: form-data; name="file"; filename="ticket.png"', "Content-Type: image/png", "",
    "synthetic", `--${boundary}`, 'Content-Disposition: form-data; name="shared"', "", "true", `--${boundary}--`, "",
  ].join("\r\n"));
  // Read the staged body while the route still owns its temporary file.
  let forwarded = "";
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    forwarded = await (init?.body as Blob).text();
    return Response.json({ id: documentId }, { status: 201 });
  });
  const response = await POST(new NextRequest(url, {
    method: "POST", body, headers: { ...headers, "Content-Type": type, "Content-Length": String(body.length) },
  }), { params: Promise.resolve({ tripId }) });
  expect(response.status).toBe(201);
  expect(upstream).toHaveBeenCalledWith(`https://django.test/api/trips/${tripId}/documents`,
    expect.objectContaining({ method: "POST", headers: { ...headers, "Content-Type": type } }));
  expect(forwarded).toBe(new TextDecoder().decode(body));
});

const multipart = "multipart/form-data; boundary=fixture";
const upload = [
  "--fixture", 'Content-Disposition: form-data; name="file"; filename="ticket.pdf"',
  "Content-Type: application/pdf", "", "synthetic", "--fixture--", "",
].join("\r\n");

function post(body: string | Uint8Array<ArrayBuffer> = upload, length = body.length, type = multipart) {
  return new NextRequest(url, {
    method: "POST", body, headers: { "Content-Type": type, "Content-Length": String(length) },
  });
}

it("rejects anonymous uploads without creating a staging directory or contacting Django", async () => {
  const upstream = vi.spyOn(globalThis, "fetch");
  const response = await POST(post(), { params: Promise.resolve({ tripId }) });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ detail: "Not authenticated." });
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.has("X-Access-Token")).toBe(false);
  expect(mkdtemp).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});

it("preserves upload validation and path errors before the anonymous refusal", async () => {
  const upstream = vi.spyOn(globalThis, "fetch");
  const invalid = { params: Promise.resolve({ tripId: "invalid" }) };
  const limit = (10 << 20) + 65536;
  for (const [request, status, detail] of [
    [post(upload, limit + 1, "text/plain"), 413, "Upload one file up to 10 MiB."],
    [post(upload, 0), 400, "Expected a multipart document with a content length."],
    [post(upload, upload.length, "text/plain"), 400, "Expected a multipart document with a content length."],
    [post(new Uint8Array(limit + 1), limit), 413, "Upload one file up to 10 MiB."],
    [post(upload, upload.length + 1), 400, "Incomplete upload."],
    [post(), 400, "Invalid document path."],
  ] as const) {
    const response = await POST(request, invalid);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ detail });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  }
  expect(upstream).not.toHaveBeenCalled();
});

it("does not use a refresh cookie before validating the body and path", async () => {
  jar.get.mockReturnValue({ value: "fixture" });
  const upstream = vi.spyOn(globalThis, "fetch");
  const incomplete = await POST(post(upload, upload.length + 1), context);
  expect(incomplete.status).toBe(400);
  expect(await incomplete.json()).toEqual({ detail: "Incomplete upload." });
  const invalid = await POST(post(), { params: Promise.resolve({ tripId: "invalid" }) });
  expect(invalid.status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  expect(jar.set).not.toHaveBeenCalled();
});

it.each([false, true])("forwards the complete upload after refresh (retry: %s)", async (retry) => {
  jar.get.mockImplementation((key) => key === "refresh_token" ? { value: "fixture" } : undefined);
  const request = post();
  if (retry) request.headers.set("Authorization", "Bearer stale");
  const bodies: string[] = [];
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (input === "https://django.test/api/auth/refresh") {
      return Response.json({ access: "fresh", refresh: "rotated" });
    }
    bodies.push(await new Response(init?.body).text());
    return Response.json({}, { status: retry && bodies.length === 1 ? 401 : 201 });
  });
  const response = await POST(request, { params: Promise.resolve({ tripId }) });
  expect(response.status).toBe(201);
  expect(response.headers.get("X-Access-Token")).toBe("fresh");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(jar.set).toHaveBeenCalledWith("refresh_token", "rotated", expect.objectContaining({ httpOnly: true }));
  expect(upstream).toHaveBeenCalledTimes(retry ? 3 : 2);
  expect(upstream).toHaveBeenLastCalledWith(`https://django.test/api/trips/${tripId}/documents`,
    expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer fresh", "Content-Type": multipart },
      signal: request.signal, cache: "no-store" }));
  expect(bodies).toEqual(retry ? [upload, upload] : [upload]);
});
