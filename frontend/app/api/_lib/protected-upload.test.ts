import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));

vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/shared/http/config", () => ({ API_BASE_URL: "https://api.example.com" }));

import { DELETE, PATCH } from "@/app/api/auth/avatar/route";
import { POST } from "@/app/api/trips/cover-upload/route";

const REFRESH_URL = "https://api.example.com/api/auth/refresh";
const FILE = new File([new Uint8Array([0, 255, 13, 10])], "ảnh (1).png", { type: "image/png" });

const json = (data: unknown, status = 200) => Response.json(data, { status });
const unauthorized = () => json({ detail: "Token is invalid." }, 401);

const routes = [
  { name: "avatar PATCH", handler: PATCH, field: "avatar" },
  { name: "avatar DELETE", handler: DELETE, field: null },
  { name: "cover POST", handler: POST, field: "file" },
] as const;

describe.each(routes)("$name upload authentication", ({ handler, field }) => {
  let refreshes: number;
  let uploads: { authorization: string | null; body: unknown; signal: AbortSignal }[];
  let onRefresh: () => void;
  let onUpload: (signal: AbortSignal) => Response | Promise<Response>;

  beforeEach(() => {
    refreshes = 0;
    uploads = [];
    onRefresh = () => {};
    onUpload = () => json({});
    const cookies = new Map([["refresh_token", "refresh-0"]]);
    jar.get.mockImplementation((name: string) => {
      const value = cookies.get(name);
      return value === undefined ? undefined : { value };
    });
    jar.set.mockImplementation((name: string, value: string) => void cookies.set(name, value));
    jar.delete.mockImplementation((name: string) => void cookies.delete(name));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const signal = init.signal ?? new AbortController().signal;
      signal.throwIfAborted();
      if (url === REFRESH_URL) {
        refreshes += 1;
        onRefresh();
        return json({ access: `access-${refreshes}`, refresh: `refresh-${refreshes}` });
      }
      uploads.push({
        authorization: new Headers(init.headers).get("Authorization"),
        body: init.body,
        signal,
      });
      return onUpload(signal);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function send(authorization?: string, signal?: AbortSignal) {
    const headers = new Headers({ "Content-Length": "2048" });
    if (authorization) headers.set("Authorization", authorization);
    const formData = async () => {
      const form = new FormData();
      if (field) form.append(field, FILE);
      return form;
    };
    return handler({ headers, signal, formData } as never);
  }

  it("does not refresh or upload again when a fresh token gets a 401", async () => {
    onUpload = unauthorized;

    const response = await send();

    expect(refreshes).toBe(1);
    expect(uploads.map((call) => call.authorization)).toEqual(["Bearer access-1"]);
    expect(response.status).toBe(401);
    expect(response.headers.get("X-Access-Token")).toBe("access-1");
    expect(jar.get("refresh_token")).toEqual({ value: "refresh-1" });
  });

  it("retries a stale bearer once with the same file", async () => {
    onUpload = unauthorized;

    const response = await send("Bearer stale");

    expect(refreshes).toBe(1);
    expect(uploads.map((call) => call.authorization)).toEqual(["Bearer stale", "Bearer access-1"]);
    expect(response.status).toBe(401);
    for (const { body } of uploads) {
      if (!field) expect(body).toBeUndefined();
      else {
        expect([...(body as FormData).keys()]).toEqual([field]);
        expect((body as FormData).get(field)).toBe(FILE);
      }
    }
  });

  it("does not replay an upload whose connection dropped", async () => {
    onUpload = () => Promise.reject(new TypeError("fetch failed"));

    const response = await send();

    expect([refreshes, uploads.length]).toEqual([1, 1]);
    expect(response.status).toBe(503);
    expect(response.headers.get("X-Access-Token")).toBe("access-1");
  });

  it("does not send the retry when the browser cancels during the refresh", async () => {
    const browser = new AbortController();
    onUpload = unauthorized;
    onRefresh = () => browser.abort();

    await send("Bearer stale", browser.signal);

    expect([refreshes, uploads.length]).toEqual([1, 1]);
  });

  it.each(["cancel", "timeout"])("stops a pending upload on %s", async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = new AbortController();
    let started = () => {};
    const uploading = new Promise<void>((resolve) => { started = resolve; });
    onUpload = (signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      started();
    });

    const pending = send("Bearer valid", browser.signal);
    await uploading;
    if (reason === "cancel") browser.abort();
    else {
      await vi.advanceTimersByTimeAsync((field ? 120_000 : 30_000) - 1);
      expect(uploads[0].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
    }

    expect(uploads[0].signal.aborted).toBe(true);
    const response = await pending;
    expect([refreshes, uploads.length]).toEqual([0, 1]);
    if (reason === "timeout") expect(response.status).toBe(504);
  });
});
