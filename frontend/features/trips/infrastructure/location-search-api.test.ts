import { CanceledError } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bffMock = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@/shared/http/bff-client", () => ({
  bff: bffMock,
}));

import {
  bffLookupLocation,
  bffSuggestLocations,
  LocationSearchError,
} from "@/features/trips/infrastructure/location-search-api";

describe("location-search-api", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    ["suggest", bffSuggestLocations],
    ["lookup", bffLookupLocation],
  ])("throws a typed error instead of hiding failed %s requests", async (_name, call) => {
    bffMock.get.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 503,
        data: { detail: "HERE location search is disabled." },
      },
    });

    await expect(call("da")).rejects.toMatchObject({
      message: "HERE location search is disabled.",
      status: 503,
    } satisfies Partial<LocationSearchError>);
  });

  it("keeps a canceled request separate from a failed one", async () => {
    const canceled = new CanceledError();
    bffMock.get.mockRejectedValue(canceled);

    await expect(bffLookupLocation("here:1")).rejects.toBe(canceled);
  });
});
