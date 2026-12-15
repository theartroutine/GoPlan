import { beforeEach, describe, expect, it, vi } from "vitest";

const bffMock = vi.hoisted(() => ({
  postForm: vi.fn(),
}));

vi.mock("@/shared/http/bff-client", () => ({
  bff: bffMock,
}));

import { bffUploadTripCover } from "@/features/trips/infrastructure/trips-api";

describe("trips-api", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("uploads a trip cover with the long transfer timeout", async () => {
    const file = new File(["cover"], "cover.jpg", { type: "image/jpeg" });
    bffMock.postForm.mockResolvedValue({
      data: { url: "https://cdn.example.com/cover.webp" },
    });

    await expect(bffUploadTripCover(file)).resolves.toBe(
      "https://cdn.example.com/cover.webp",
    );

    expect(bffMock.postForm).toHaveBeenCalledWith(
      "/api/trips/cover-upload",
      expect.any(FormData),
      { timeout: 120_000 },
    );
    const form = bffMock.postForm.mock.calls[0][1] as FormData;
    expect(form.get("file")).toBe(file);
  });
});
