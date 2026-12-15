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
    await expect(pending).resolves.toEqual({
      kind: "network_error",
      detail: "Authentication service is temporarily unavailable.",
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

  it("does not reflect non-JSON upstream error bodies", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response("<html>debug traceback</html>", {
        status: 500,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const result = await callAuthUpstream("/api/auth/me", { method: "GET" });

    expect(result.kind).toBe("response");
    if (result.kind === "response") {
      expect(result.ok).toBe(false);
      expect(result.data).toEqual({
        detail: "Authentication service is temporarily unavailable.",
      });
    }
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
