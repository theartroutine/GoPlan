import { describe, expect, it } from "vitest";

import { getTripCountdownState } from "./trip-countdown";

const today = "2026-05-18";

describe("getTripCountdownState", () => {
  it.each([
    ["PLANNING", "2026-05-30", { kind: "future", daysUntilStart: 12 }],
    ["PLANNING", "2026-05-19", { kind: "future", daysUntilStart: 1 }],
    ["PLANNING", today, { kind: "planning" }],
    ["PLANNING", "2026-04-10", { kind: "planning" }],
    ["ONGOING", "2026-05-30", { kind: "in_progress" }],
    ["ONGOING", "2026-04-10", { kind: "in_progress" }],
    ["COMPLETED", "2026-05-30", { kind: "completed" }],
    ["COMPLETED", today, { kind: "completed" }],
    ["CANCELLED", "2026-05-30", { kind: "cancelled" }],
  ] as const)("respects %s with scheduled start %s", (status, start, expected) => {
    expect(getTripCountdownState({ start, status, today })).toEqual(expected);
  });
});
