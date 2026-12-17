import { describe, expect, it } from "vitest";

import { getMemoryActions, tripAcceptsMemoryChanges } from "@/features/trips/domain/memory-permissions";

const manager = {
  can_manage: true,
  can_rename: true,
  can_retry: true,
  can_delete: true,
  can_enable_share: true,
  share: { enabled: true, url: "https://goplan.test/s/1" },
};

describe("memory permissions", () => {
  it("accepts changes on planning, ongoing and completed trips only", () => {
    expect(tripAcceptsMemoryChanges("PLANNING")).toBe(true);
    expect(tripAcceptsMemoryChanges("ONGOING")).toBe(true);
    expect(tripAcceptsMemoryChanges("COMPLETED")).toBe(true);
    expect(tripAcceptsMemoryChanges("CANCELLED")).toBe(false);
    expect(tripAcceptsMemoryChanges(null)).toBe(false);
  });

  it("closes every change except disabling a link once the trip is cancelled", () => {
    expect(getMemoryActions(manager, "COMPLETED")).toEqual({
      rename: true, retry: true, delete: true, enableShare: true, disableShare: true,
    });
    expect(getMemoryActions(manager, "CANCELLED")).toEqual({
      rename: false, retry: false, delete: false, enableShare: false, disableShare: true,
    });
  });

  it("needs the manager role and an enabled link to disable it", () => {
    expect(getMemoryActions({ ...manager, can_manage: false }, "CANCELLED").disableShare).toBe(false);
    expect(
      getMemoryActions({ ...manager, share: { enabled: false, url: null } }, "CANCELLED").disableShare,
    ).toBe(false);
  });

  it("trusts the server flags on an open trip", () => {
    const member = { ...manager, can_manage: false, can_rename: false, can_retry: false, can_delete: false, can_enable_share: false };
    expect(getMemoryActions(member, "ONGOING")).toEqual({
      rename: false, retry: false, delete: false, enableShare: false, disableShare: false,
    });
  });
});
