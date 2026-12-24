import { describe, expect, it, vi } from "vitest";

import { formatDateOnly, getInclusiveDateOnlySpan } from "@/features/trips/domain/date-only";

describe("date-only helpers", () => {
  it("formats YYYY-MM-DD values without shifting the calendar day", () => {
    expect(
      formatDateOnly("2026-06-01", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    ).toBe("Jun 1, 2026");
  });

  it("keeps the calendar day when the device zone changes between calls", () => {
    const fields = { weekday: "short", month: "short", day: "numeric" } as const;
    try {
      vi.stubEnv("TZ", "America/Los_Angeles");
      expect(new Date(2026, 5, 1).getTimezoneOffset()).toBe(420);
      expect(formatDateOnly("2026-06-01", fields)).toBe("Mon, Jun 1");
      vi.stubEnv("TZ", "Asia/Tokyo");
      expect(new Date(2026, 5, 1).getTimezoneOffset()).toBe(-540);
      expect(formatDateOnly("2026-06-01", fields)).toBe("Mon, Jun 1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps each set of fields separate", () => {
    expect(formatDateOnly("2026-06-01", { month: "short" })).toBe("Jun");
    expect(formatDateOnly("2026-06-01", { month: "long" })).toBe("June");
    expect(formatDateOnly("2026-06-01", { day: "numeric" })).toBe("1");
    expect(formatDateOnly("2026-06-01", { month: "short", day: "numeric", year: undefined })).toBe("Jun 1");
  });

  it("creates one formatter per set of fields", () => {
    const create = vi.spyOn(Intl, "DateTimeFormat");
    try {
      formatDateOnly("2026-06-01", { year: "2-digit" });
      formatDateOnly("2026-06-02", { year: "2-digit" });
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      create.mockRestore();
    }
  });

  it("keeps an explicit locale, time zone and time fields", () => {
    const fields = { month: "short", day: "numeric" } as const;
    try {
      vi.stubEnv("TZ", "Asia/Tokyo");
      expect(formatDateOnly("2026-06-01", fields)).toBe("Jun 1");
      expect(formatDateOnly("2026-06-01", fields, "en-GB")).toBe("1 Jun");
      // Midnight in Tokyo is still the previous day in New York.
      expect(formatDateOnly("2026-06-01", { ...fields, timeZone: "America/New_York" })).toBe("May 31");
      expect(formatDateOnly("2026-06-01", { ...fields, hour: "2-digit", hourCycle: "h23" })).toBe("Jun 1, 00");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("formats days that start or end daylight saving time", () => {
    const fields = { weekday: "short", month: "short", day: "numeric" } as const;
    try {
      // Midnight does not exist in Cairo on 24 April 2026.
      vi.stubEnv("TZ", "Africa/Cairo");
      expect(new Date(2026, 3, 24).getHours()).toBe(1);
      expect(formatDateOnly("2026-04-24", fields)).toBe("Fri, Apr 24");
      expect(formatDateOnly("2026-10-30", fields)).toBe("Fri, Oct 30");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("counts inclusive trip days correctly across DST boundaries", () => {
    expect(getInclusiveDateOnlySpan("2026-03-07", "2026-03-09")).toBe(3);
  });
});
