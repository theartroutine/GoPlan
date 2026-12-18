import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { bindOfflineAccount } from "@/shared/offline/session";
import { bff } from "@/shared/http/bff-client";

const files = vi.hoisted(() => ({
  bindDocuments: vi.fn(async () => {}), removeDocuments: vi.fn(),
  documentIndex: vi.fn(async () => ({ account: "other" })), database: "documents",
}));
vi.mock("@/public/offline-document-store", () => files);
vi.mock("@/public/offline-store.js", () => ({
  accountId: async (id: string) => id, bindOffline: async () => ({ records: [] }),
  forgetOffline: vi.fn(), notifyOfflineChange: vi.fn(),
}));

afterEach(() => {
  tokenManager.clear();
  vi.unstubAllGlobals();
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

function throttledAdapter(config: InternalAxiosRequestConfig) {
  const headers = new AxiosHeaders({ "retry-after": "37" });
  return Promise.reject(
    new AxiosError("Too many requests", "ERR_BAD_REQUEST", config, null, {
      status: 429,
      statusText: "Too Many Requests",
      data: {},
      headers,
      config,
    }),
  );
}

describe("bff client 429 toast", () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
  });

  it("toasts the Retry-After message by default", async () => {
    await expect(
      bff.get("/api/anything", { adapter: throttledAdapter }),
    ).rejects.toThrow();

    expect(toast.error).toHaveBeenCalledWith(
      "Too many requests. Please try again in 37s.",
    );
  });

  it("suppresses the toast when suppressThrottleToast is set", async () => {
    await expect(
      bff.get("/api/anything", {
        adapter: throttledAdapter,
        suppressThrottleToast: true,
      }),
    ).rejects.toThrow();

    expect(toast.error).not.toHaveBeenCalled();
  });
});

it("does not clear another account's files on a stale tab's trip denial", async () => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", { subtle: {} });
  await bindOfflineAccount("viewer");
  await expect(bff.get("/api/trips/ab", {
    adapter: async (config) => {
      throw new AxiosError("Not found", "ERR_BAD_REQUEST", config, null, {
        status: 404, statusText: "Not Found", data: {}, headers: new AxiosHeaders(), config,
      });
    },
  })).rejects.toMatchObject({ response: { status: 404 } });
  expect(files.documentIndex).toHaveBeenCalledOnce();
  expect(files.removeDocuments).not.toHaveBeenCalled();
});

describe("bff client session token capture", () => {
  it("refreshes the access token for responses belonging to the active session", async () => {
    tokenManager.set("token-a-1");
    await bff.get("/api/payments", {
      adapter: async (config) => ({
        status: 200,
        statusText: "OK",
        data: {},
        headers: new AxiosHeaders({ "x-access-token": "token-a-2" }),
        config,
      }),
    });
    expect(tokenManager.get()).toBe("token-a-2");
  });

  it("ignores a rotated access token from an in-flight request after switching accounts or logging out", async () => {
    tokenManager.set("token-a-1");
    let postStarted!: () => void;
    const waitPostStarted = new Promise<void>((resolve) => { postStarted = resolve; });
    let finishStalePost!: () => void;
    const stalePost = bff.post(
      "/api/trips/trip-1/settlement/transfers/transfer-1/sent",
      undefined,
      {
        adapter: (config) => {
          postStarted();
          return new Promise((resolve) => {
            finishStalePost = () =>
              resolve({
                status: 200,
                statusText: "OK",
                data: {},
                headers: new AxiosHeaders({ "x-access-token": "token-a-2" }),
                config,
              });
          });
        },
      },
    );

    await waitPostStarted;
    // Switch directly to account B while account A's POST is still in flight.
    tokenManager.set("token-b-1");
    finishStalePost();
    await stalePost;

    expect(tokenManager.get()).toBe("token-b-1");

    // Logging out also rejects late tokens from the prior session.
    let getStarted!: () => void;
    const waitGetStarted = new Promise<void>((resolve) => { getStarted = resolve; });
    let finishBeforeLogout!: () => void;
    const beforeLogout = bff.get("/api/payments", {
      adapter: (config) => {
        getStarted();
        return new Promise((resolve) => {
          finishBeforeLogout = () =>
            resolve({
              status: 200,
              statusText: "OK",
              data: {},
              headers: new AxiosHeaders({ "x-access-token": "token-b-2" }),
              config,
            });
        });
      },
    });

    await waitGetStarted;
    tokenManager.clear();
    finishBeforeLogout();
    await beforeLogout;

    expect(tokenManager.get()).toBeNull();
  });
});
