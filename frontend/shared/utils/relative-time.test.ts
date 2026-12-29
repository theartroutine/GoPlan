import { afterAll, describe, expect, it, vi } from "vitest";

// Pin the viewer's zone before the module under test builds its formatters.
const previousZone = vi.hoisted(() => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  return zone;
});

import { formatRelativeTime } from "@/shared/utils/relative-time";

afterAll(() => {
  if (previousZone === undefined) delete process.env.TZ;
  else process.env.TZ = previousZone;
});

const NOW = Date.parse("2026-12-20T00:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// 01:30 on 11 Dec in Tokyo, still 08:30 on 10 Dec for a viewer in Los Angeles.
const ACROSS_MIDNIGHT = "2026-12-10T16:30:00Z";

describe("formatRelativeTime", () => {
  it("keeps elapsed labels for the last week regardless of zone", () => {
    const sixDays = new Date(NOW - (7 * DAY - HOUR)).toISOString();
    expect(formatRelativeTime(sixDays, undefined, NOW)).toBe("6 days ago");
    expect(formatRelativeTime(sixDays, "Asia/Tokyo", NOW)).toBe("6 days ago");
    expect(formatRelativeTime(new Date(NOW - 5 * 60_000).toISOString(), "Asia/Tokyo", NOW)).toBe("5 minutes ago");
  });

  it("switches to an absolute time at exactly seven days", () => {
    const sevenDays = new Date(NOW - 7 * DAY).toISOString();
    expect(formatRelativeTime(sevenDays, "Asia/Tokyo", NOW)).toBe("12/13/2026, 09:00 AM");
  });

  it("shows a trip event on the trip's date when the viewer is past midnight elsewhere", () => {
    expect(formatRelativeTime(ACROSS_MIDNIGHT, "Asia/Tokyo", NOW)).toBe("12/11/2026, 01:30 AM");
  });

  it("reuses formatters across interleaved trips without caching dates or elapsed labels", () => {
    const create = vi.spyOn(Intl, "DateTimeFormat");
    try {
      const zone = "Asia/Ho_Chi_Minh";
      const then = Date.parse(ACROSS_MIDNIGHT);
      expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, then)).toBe("just now");
      expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, then + HOUR)).toBe("1 hour ago");
      expect(create).not.toHaveBeenCalled();
      expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, NOW)).toBe("12/10/2026, 11:30 PM");
      expect(formatRelativeTime(ACROSS_MIDNIGHT, "Europe/Paris", NOW)).toBe("12/10/2026, 05:30 PM");
      expect(formatRelativeTime("2026-12-10T17:30:00Z", zone, NOW)).toBe("12/11/2026, 12:30 AM");
      expect(formatRelativeTime("invalid", zone, NOW)).toBe("");
      expect(create).toHaveBeenCalledTimes(2);
    } finally {
      create.mockRestore();
    }
  });

  it("evicts old trip formatters when many different zones arrive", () => {
    const zone = "Pacific/Auckland";
    const label = formatRelativeTime(ACROSS_MIDNIGHT, zone, NOW);
    for (let i = 1; i <= 8; i++) {
      formatRelativeTime(ACROSS_MIDNIGHT, `Etc/GMT+${i}`, NOW);
      formatRelativeTime(ACROSS_MIDNIGHT, `Etc/GMT-${i}`, NOW);
    }
    const create = vi.spyOn(Intl, "DateTimeFormat");
    try {
      expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, NOW)).toBe(label);
      expect(create).toHaveBeenCalledOnce();
    } finally {
      create.mockRestore();
    }
  });

  it("keeps personal events in the viewer's zone without a label", () => {
    expect(formatRelativeTime(ACROSS_MIDNIGHT, undefined, NOW)).toBe("12/10/2026, 08:30 AM");
  });

  it.each([null, "Mars/Base"])("names the current viewer's zone for trip zone %s", (zone) => {
    expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, NOW)).toBe("12/10/2026, 08:30 AM PST");
    try {
      process.env.TZ = "UTC";
      expect(formatRelativeTime(ACROSS_MIDNIGHT, zone, NOW)).toBe("12/10/2026, 04:30 PM UTC");
    } finally {
      process.env.TZ = "America/Los_Angeles";
    }
  });

  it("follows the trip zone across a daylight saving change", () => {
    const now = Date.parse("2026-04-01T00:00:00Z");
    // New York springs forward at 02:00 EST (07:00 UTC) on 8 March 2026.
    expect(formatRelativeTime("2026-03-08T06:30:00Z", "America/New_York", now)).toBe("03/08/2026, 01:30 AM");
    expect(formatRelativeTime("2026-03-08T07:30:00Z", "America/New_York", now)).toBe("03/08/2026, 03:30 AM");
  });
});
