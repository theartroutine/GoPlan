import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => vi.unstubAllGlobals());

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@/features/auth/infrastructure/token-manager", () => ({
  tokenManager: { get: () => null, set: vi.fn() },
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
