import { describe, expect, it, vi } from "vitest";

import {
  TRIP_PHOTO_PREPROCESS_TARGET,
  mergeTripPhotoFiles,
  prepareTripPhotoFiles,
} from "@/features/trips/domain/prepare-trip-photo-files";
import type { PreprocessResult } from "@/shared/lib/image-preprocess";

function okResult(file: File): PreprocessResult {
  return { ok: true, file, wasProcessed: true };
}

describe("prepareTripPhotoFiles", () => {
  it("preprocesses every file with the trip photo target, then validates", async () => {
    const input = [
      new File(["a"], "a.heic", { type: "image/heic" }),
      new File(["b"], "b.jpg", { type: "image/jpeg" }),
    ];
    const processed = [
      new File(["a"], "a.webp", { type: "image/webp" }),
      new File(["b"], "b.jpg", { type: "image/jpeg" }),
    ];
    const preprocess = vi
      .fn()
      .mockResolvedValueOnce(okResult(processed[0]))
      .mockResolvedValueOnce({ ok: true, file: processed[1], wasProcessed: false });

    const result = await prepareTripPhotoFiles(input, preprocess);

    expect(preprocess).toHaveBeenCalledTimes(2);
    expect(preprocess).toHaveBeenCalledWith(input[0], TRIP_PHOTO_PREPROCESS_TARGET);
    expect(result).toEqual({ ok: true, files: processed });
  });

  it("maps UNSUPPORTED to a format message", async () => {
    const preprocess = vi.fn().mockResolvedValue({ ok: false, code: "UNSUPPORTED" });

    const result = await prepareTripPhotoFiles(
      [new File(["x"], "x.svg", { type: "image/svg+xml" })],
      preprocess,
    );

    expect(result).toEqual({
      ok: false,
      message: "Use JPEG, PNG, WebP, or HEIC photos. SVG and other formats are not supported.",
    });
  });

  it("maps UNREADABLE to a decode-failure message", async () => {
    const preprocess = vi.fn().mockResolvedValue({ ok: false, code: "UNREADABLE" });

    const result = await prepareTripPhotoFiles(
      [new File(["x"], "broken.heic", { type: "image/heic" })],
      preprocess,
    );

    expect(result).toEqual({
      ok: false,
      message: "Could not read this photo. Convert it to JPEG and try again.",
    });
  });

  it("rejects more than 20 files before decoding", async () => {
    const files = Array.from({ length: 21 }, (_, i) =>
      new File(["x"], `p${i}.jpg`, { type: "image/jpeg" }),
    );
    const preprocess = vi
      .fn()
      .mockImplementation((file: File) =>
        Promise.resolve({ ok: true, file, wasProcessed: false }),
      );

    const result = await prepareTripPhotoFiles(files, preprocess);

    expect(result).toEqual({ ok: false, message: "Upload up to 20 photos at a time." });
    expect(preprocess).not.toHaveBeenCalled();
  });

  it("stops decoding the remaining files when the review is discarded", async () => {
    const controller = new AbortController();
    const preprocess = vi.fn(async (file: File) => {
      controller.abort();
      return okResult(file);
    });
    const files = [new File(["a"], "a.jpg"), new File(["b"], "b.jpg")];
    await expect(prepareTripPhotoFiles(files, preprocess, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(preprocess).toHaveBeenCalledTimes(1);
  });

  it("validates total upload size on the processed output, not the input", async () => {
    const input = [
      new File(["a"], "a.jpg", { type: "image/jpeg" }),
      new File(["b"], "b.jpg", { type: "image/jpeg" }),
    ];
    // Small inputs grow past the 50 MiB total budget after processing; the
    // total check runs before the per-file check, so this exercises it.
    const bigChunk = new Uint8Array(26 * 1024 * 1024);
    const preprocess = vi.fn().mockImplementation((file: File) =>
      Promise.resolve({
        ok: true,
        file: new File([bigChunk], file.name, { type: "image/jpeg" }),
        wasProcessed: true,
      }),
    );

    const result = await prepareTripPhotoFiles(input, preprocess);

    expect(result).toEqual({ ok: false, message: "Upload up to 50 MiB of photos at a time." });
  });
});

describe("mergeTripPhotoFiles", () => {
  function photo(bytes: number[], name = "photo.jpg") {
    const data = Uint8Array.from(bytes);
    // jsdom's File lacks arrayBuffer().
    return Object.assign(new File([data], name, { type: "image/jpeg" }), {
      arrayBuffer: vi.fn(async () => data.buffer),
    });
  }

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
    "rejects renamed duplicates but keeps any one-byte difference at size %i",
    async (size) => {
      const signal = new AbortController().signal;
      const bytes = Array.from({ length: size }, (_, i) => 255 - i);
      const original = photo(bytes);
      const duplicate = photo(bytes, "copy.jpg");
      const result = await mergeTripPhotoFiles([original], [duplicate], undefined, signal);
      expect(result).toEqual({ ok: false, message: "This photo is already in your selection." });

      for (let i = 0; i < size; i++) {
        const changed = photo(bytes.with(i, 0));
        const merged = await mergeTripPhotoFiles([original], [changed], undefined, signal);
        expect(merged.ok && merged.files[1]).toBe(changed);
      }
    },
  );

  it("skips other sizes and reuses the candidate bytes across comparisons", async () => {
    const otherSize = photo([1]);
    const first = photo([1, 2, 3, 4]);
    const second = photo([1, 2, 3, 5]);
    const copy = photo([1, 2, 3, 5]);
    const signal = new AbortController().signal;
    const result = await mergeTripPhotoFiles([otherSize, first, second], [copy], undefined, signal);
    expect(result.ok).toBe(false);
    expect(otherSize.arrayBuffer).not.toHaveBeenCalled();
    expect(copy.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(second.arrayBuffer).toHaveBeenCalledTimes(1);
  });

  it("stops before reading another same-size file after cancellation", async () => {
    const controller = new AbortController();
    const first = photo([1]);
    const second = photo([2]);
    first.arrayBuffer.mockImplementationOnce(async () => {
      controller.abort();
      return Uint8Array.of(1).buffer;
    });
    await expect(mergeTripPhotoFiles([first, second], [photo([2])], undefined, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(second.arrayBuffer).not.toHaveBeenCalled();
  });
});
