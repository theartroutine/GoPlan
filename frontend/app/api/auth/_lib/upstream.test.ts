import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { callAuthUpstream } from "@/app/api/auth/_lib/upstream";

vi.mock("@/shared/http/config", () => ({
  API_BASE_URL: "https://api.example.com",
}));

// Behaves like fetch: never settles until its signal aborts.
function hangUntilAborted(_url: string | URL | Request, init?: RequestInit) {
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
  });
}

describe("callAuthUpstream", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    delete process.env.GOPLAN_INTERNAL_PROXY_SECRET;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a timeout when Django does not answer within 30 seconds", async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(hangUntilAborted);

    let settled = false;
    const pending = callAuthUpstream("/api/trips/", { method: "POST" }).finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      kind: "timeout",
      detail: expect.stringContaining("took too long"),
    });
  });

  it("waits for the longer limit a caller passes", async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(hangUntilAborted);

    let settled = false;
    // Routes pass the client's signal too; it must not disable the timer.
    const pending = callAuthUpstream(
      "/api/trips/trip/photos",
      { method: "POST", signal: new AbortController().signal },
      null,
      { timeoutMs: 120_000 },
    ).finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(90_000);
    await expect(pending).resolves.toMatchObject({ kind: "timeout" });
  });

  it("aborts the Django call when the client cancels its request", async () => {
    vi.mocked(fetch).mockImplementation(hangUntilAborted);
    const client = new AbortController();

    const pending = callAuthUpstream("/api/trips/", {
      method: "POST",
      signal: client.signal,
    });
    client.abort();

    // A cancelled client gets no response, so this is not reported as a timeout.
    // A trips call must not claim the authentication service is down.
    await expect(pending).resolves.toEqual({
      kind: "network_error",
      detail: "The service is temporarily unavailable. Please try again.",
    });
    const forwarded = vi.mocked(fetch).mock.calls[0][1]?.signal;
    expect(forwarded?.aborted).toBe(true);
  });

  it("clears its timer once Django answers", async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValue(Response.json({ ok: true }));

    await expect(
      callAuthUpstream("/api/auth/me", { method: "GET" }),
    ).resolves.toMatchObject({ kind: "response", status: 200 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the authentication wording for network failures on auth endpoints", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("fetch failed"));

    await expect(
      callAuthUpstream("/api/auth/me", { method: "GET" }),
    ).resolves.toEqual({
      kind: "network_error",
      detail: "Authentication service is temporarily unavailable.",
    });
  });

  it("does not reflect non-JSON upstream error bodies", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response("<html>debug traceback</html>", {
        status: 500,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const result = await callAuthUpstream("/api/auth/me", { method: "GET" });

    expect(result).toMatchObject({
      kind: "response",
      ok: false,
      status: 500,
      data: { detail: "Request failed." },
    });
  });

  it("keeps the status of a non-JSON 502 and words it for the caller", async () => {
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response("<html>Bad Gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }),
    );

    await expect(
      callAuthUpstream("/api/trips/trip/photos", { method: "GET" }),
    ).resolves.toMatchObject({
      ok: false,
      status: 502,
      data: { detail: "The service is temporarily unavailable. Please try again." },
    });
    await expect(
      callAuthUpstream("/api/auth/me", { method: "GET" }),
    ).resolves.toMatchObject({
      ok: false,
      status: 502,
      data: { detail: "Authentication service is temporarily unavailable." },
    });
  });

  it("maps a non-JSON 413 and 429 to neutral messages and keeps Retry-After", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response("Request Entity Too Large", {
          status: 413,
          headers: { "Content-Type": "text/plain" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("slow down", {
          status: 429,
          headers: { "Content-Type": "text/plain", "Retry-After": "12" },
        }),
      );

    await expect(
      callAuthUpstream("/api/trips/trip/photos", { method: "POST" }),
    ).resolves.toMatchObject({
      ok: false,
      status: 413,
      data: { detail: "The request is too large." },
    });

    const throttled = await callAuthUpstream("/api/trips/", { method: "GET" });
    expect(throttled).toMatchObject({
      ok: false,
      status: 429,
      data: { detail: "Too many requests. Please try again later." },
    });
    if (throttled.kind === "response") {
      expect(throttled.headers?.get("Retry-After")).toBe("12");
    }
  });

  it("treats a non-JSON 2xx as a failed upstream call, not a success", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response("<html>login portal</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    await expect(
      callAuthUpstream("/api/trips/", { method: "GET" }),
    ).resolves.toMatchObject({
      kind: "response",
      ok: false,
      status: 502,
      data: { detail: "The service is temporarily unavailable. Please try again." },
    });
  });

  it("still passes an empty 204 through as a success", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      callAuthUpstream("/api/trips/trip", { method: "DELETE" }),
    ).resolves.toMatchObject({ kind: "response", ok: true, status: 204, data: null });
  });

  it("forwards Cloudflare client IP with the internal proxy secret", async () => {
    process.env.GOPLAN_INTERNAL_PROXY_SECRET = "test-proxy-secret";
    vi.mocked(fetch).mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await callAuthUpstream(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      new Headers({ "CF-Connecting-IP": "203.0.113.17" }),
    );

    expect(fetch).toHaveBeenCalledWith(
      "https://api.example.com/api/auth/login",
      expect.objectContaining({
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          "X-GoPlan-Client-IP": "203.0.113.17",
          "X-GoPlan-Internal-Proxy-Secret": "test-proxy-secret",
        }),
      }),
    );
  });

  it("does not trust client-supplied internal proxy headers", async () => {
    process.env.GOPLAN_INTERNAL_PROXY_SECRET = "test-proxy-secret";
    vi.mocked(fetch).mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await callAuthUpstream(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      new Headers({
        "X-GoPlan-Client-IP": "203.0.113.17",
        "X-GoPlan-Internal-Proxy-Secret": "attacker-secret",
      }),
    );

    expect(fetch).toHaveBeenCalledWith(
      "https://api.example.com/api/auth/login",
      expect.objectContaining({
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );
  });
});
