import { afterEach, describe, expect, it, vi } from "vitest";

import { PreviewQueue } from "./preview-queue";

function subscriber() {
  return { ready: vi.fn(), failed: vi.fn() };
}

afterEach(() => vi.useRealTimers());

describe("PreviewQueue", () => {
  it("bounds in-flight work, shares a request and drops stale jobs", async () => {
    const queue = new PreviewQueue(vi.fn(), () => false);
    const pending = Array.from({ length: 6 }, () => Promise.withResolvers<Blob>());
    const fetchBlob = vi.fn((signal: AbortSignal) => {
      signal.throwIfAborted();
      return pending[fetchBlob.mock.calls.length - 1].promise;
    });
    const first = subscriber();
    const release = queue.subscribe("a", fetchBlob, first);
    const second = subscriber();
    const releaseSecond = queue.subscribe("a", fetchBlob, second);
    const cancel = ["b", "c", "d", "e", "f"].map((id) =>
      queue.subscribe(id, fetchBlob, subscriber()),
    );
    expect(fetchBlob).toHaveBeenCalledTimes(4);
    release();
    expect(fetchBlob.mock.calls[0][0].aborted).toBe(false);
    releaseSecond();
    expect(fetchBlob.mock.calls[0][0].aborted).toBe(true);
    cancel[3]();
    const replacement = subscriber();
    queue.subscribe("a", fetchBlob, replacement);
    pending[0].resolve(new Blob());
    await pending[0].promise;
    expect(first.ready).not.toHaveBeenCalled();
    expect(second.ready).not.toHaveBeenCalled();
    expect(fetchBlob).toHaveBeenCalledTimes(5);
    pending[1].resolve(new Blob());
    await pending[1].promise;
    expect(fetchBlob).toHaveBeenCalledTimes(6);
    pending[5].resolve(new Blob());
    await pending[5].promise;
    expect(replacement.ready).toHaveBeenCalledOnce();
    queue.clear();
  });

  it("honors Retry-After across subscribers without retrying stale previews", async () => {
    vi.useFakeTimers();
    const onPause = vi.fn();
    const queue = new PreviewQueue(onPause, () => false);
    const fetchBlob = vi.fn().mockRejectedValueOnce({
      response: { status: 429, headers: { "retry-after": "7" } },
    }).mockResolvedValue(new Blob());
    const visible = subscriber();
    queue.subscribe("a", fetchBlob, visible);
    await vi.advanceTimersByTimeAsync(0);
    queue.subscribe("stale", fetchBlob, subscriber())();
    queue.subscribe("b", fetchBlob, subscriber());
    await vi.advanceTimersByTimeAsync(6999);
    expect(onPause).toHaveBeenCalledExactlyOnceWith(7);
    expect(fetchBlob).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchBlob).toHaveBeenCalledTimes(3);
    expect(visible.ready).toHaveBeenCalledOnce();
  });

  it("continues loading memory posters during a photo cooldown", async () => {
    vi.useFakeTimers();
    const queue = new PreviewQueue(vi.fn(), () => false);
    const photo = vi.fn().mockRejectedValue({
      response: { status: 429, headers: { "retry-after": "900" } },
    });
    const release = queue.subscribe("photo", photo, subscriber());
    await vi.advanceTimersByTimeAsync(0);
    release();
    const poster = subscriber();
    queue.subscribe("poster", async () => new Blob(), poster, "poster");
    await vi.advanceTimersByTimeAsync(0);
    expect(poster.ready).toHaveBeenCalledOnce();
    queue.clear();
  });

  it("evicts old blobs by size and expires reuse even within the same trip", async () => {
    vi.useFakeTimers();
    const queue = new PreviewQueue(vi.fn(), () => false);
    const blob = new Blob([new Uint8Array(7 * 1024 * 1024)]);
    const fetchBlob = vi.fn().mockResolvedValue(blob);
    const read = async (key: string) => {
      queue.subscribe(key, fetchBlob, subscriber());
      await vi.advanceTimersByTimeAsync(0);
    };
    await read("a");
    await read("a");
    expect(fetchBlob).toHaveBeenCalledOnce();
    await read("b");
    await read("a");
    expect(fetchBlob).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(120_000);
    await read("a");
    expect(fetchBlob).toHaveBeenCalledTimes(4);
  });
});
