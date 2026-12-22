import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/api/_lib/protected-upstream", () => ({
  buildProtectedResponse: (data: unknown, _token?: string, status = 200) => Response.json(data, { status }),
  protectedUpstreamCall: async () => ({ ok: true, data: { user: { id: "user-1" } }, status: 200 }),
}));

import { GET as lookup } from "@/app/api/location-search/lookup/route";
import { GET as suggest } from "@/app/api/location-search/suggest/route";

vi.hoisted(() => {
  process.env.HERE_API_KEY = "demo-key";
});

describe.each([
  { name: "lookup", GET: lookup, query: "id=here:1" },
  { name: "suggest", GET: suggest, query: "q=hoi" },
])("$name when HERE stalls after its headers", ({ name, GET, query }) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("ENABLE_HERE_LOCATION_SEARCH", "true");
    vi.stubEnv("HERE_LOCATION_SEARCH_FETCH_TIMEOUT_MS", "5000");
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => new Response(
      new ReadableStream({
        start(body) {
          init.signal?.addEventListener("abort", () => body.error(new Error("aborted")));
        },
      }),
    )));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function start(signal: AbortSignal) {
    const done = vi.fn();
    void GET({
      headers: new Headers(),
      nextUrl: new URL(`http://localhost/api/location-search/${name}?${query}`),
      signal,
    } as never).then((response) => done(response.status));
    return done;
  }

  it("stops at the time limit", async () => {
    const done = start(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith(502);
  });

  it("stops when the browser cancels", async () => {
    const browser = new AbortController();
    const done = start(browser.signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).not.toHaveBeenCalled();
    browser.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledWith(502);
  });
});
