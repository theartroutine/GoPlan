import { afterEach, expect, it, vi } from "vitest";

import { bff } from "@/shared/http/bff-client";
import { checkReceiptHeader, drawReceipt, scanReceipt } from "./receipt-scan";

vi.mock("@/shared/http/bff-client", () => ({ bff: { post: vi.fn().mockResolvedValue({}) } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("rejects unrecognized data, mismatched formats and large dimensions before decoding", async () => {
  const png = new DataView(new ArrayBuffer(24));
  png.setUint32(0, 0x89504e47);
  png.setUint32(4, 0x0d0a1a0a);
  png.setUint32(12, 0x49484452);
  png.setUint32(16, 4000);
  png.setUint32(20, 3000);
  expect(checkReceiptHeader(png, "image/png")).toBe(true);
  expect(checkReceiptHeader(png, "image/jpeg")).toBe(false);
  png.setUint32(20, 8000);
  expect(checkReceiptHeader(png, "image/png")).toBe(false);
  const jpeg = new DataView(new ArrayBuffer(24));
  jpeg.setUint32(0, 0xffd8ffe0);
  jpeg.setUint16(4, 2);
  jpeg.setUint16(6, 0xffc2);
  jpeg.setUint16(11, 1024);
  jpeg.setUint16(13, 2048);
  expect(checkReceiptHeader(jpeg, "image/jpeg")).toBe(true);
  jpeg.setUint16(4, 0xffff);
  expect(checkReceiptHeader(jpeg, "image/jpeg")).toBe(false);
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  const big = new File([], "large.png", { type: "image/png" });
  Object.defineProperty(big, "size", { value: 10485761 });
  await expect(drawReceipt(big, document.createElement("canvas"), new AbortController().signal)).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
});

it("terminates stalled recognition and reports only a bounded metric even when telemetry fails", async () => {
  const timer = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  const stop = vi.fn();
  vi.stubGlobal("Worker", class {
    terminate = stop;
    postMessage() { timer.abort(); }
  });
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "getContext", { value: () => ({ getImageData: () => ({ data: new Uint8Array(4) }) }) });
  vi.mocked(bff.post).mockRejectedValueOnce(new Error("Unavailable"));
  await expect(scanReceipt("trip", canvas, "VND", true, false, new AbortController().signal)).rejects.toThrow();
  expect(stop).toHaveBeenCalledOnce();
  expect(bff.post).toHaveBeenCalledWith("/api/trips/trip/receipt-scans", {
    outcome: "timeout", retry: false, latency_ms: expect.any(Number),
  }, { suppressThrottleToast: true });
});
