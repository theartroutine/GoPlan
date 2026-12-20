import { describe, expect, it } from "vitest";

import { buildExpenseDetailResponse, buildExpenseParticipantContribution } from "@/features/trips/presentation/expenses-test-helpers";

import { expenseSelection, initialSplit, previewShares, previewSplit } from "./expense-split";
import type { TripMemberItem } from "./types";

describe("custom share preview in snapshot order", () => {
  const ids = ["c", "a", "b"];
  const percentages = { ...initialSplit(), mode: "PERCENTAGE", PERCENTAGE: { a: "37.5", b: "37.50", c: "25" } } as const;
  it.each([
    ["101", "VND", ["25", "38", "38"]],
    ["0.01", "USD", ["0.00", "0.01", "0.00"]],
    ["999999999999.99", "USD", ["250000000000.00", "375000000000.00", "374999999999.99"]],
  ] as const)("ranks fractional remainders on %s %s", (amount, currency, expected) => {
    const result = previewSplit(amount, currency, ids, percentages);
    expect([...result.shares.values()]).toEqual(expected);
    expect(result.payload.split_values?.map((row) => row.value)).toEqual(["25", "37.5", "37.50"]);
  });

  it("requires complete shares, with zero allowed and no values from unselected users", () => {
    const amounts = { ...initialSplit(), mode: "AMOUNT", AMOUNT: { c: "0", a: "1.21", b: "2" } } as const;
    const result = previewSplit("1.21", "USD", ids.slice(0, 2), amounts);
    expect([...result.shares.values()]).toEqual(["0.00", "1.21"]);
    expect(result.payload.split_values).toHaveLength(2);
    expect(previewSplit("1.22", "USD", ids.slice(0, 2), amounts).error).toBe("$0.01 left to assign.");
    expect(previewSplit("1.20", "USD", ids.slice(0, 2), amounts).error).toBe("Over by $0.01.");
    expect(previewSplit("121", "VND", ids, amounts).error).toMatch(/VND/);
    for (const c of ["", "-25", "25.001", "24.99", "25.01", "1e2"]) {
      const result = previewSplit("100", "VND", ids, { ...percentages, PERCENTAGE: { ...percentages.PERCENTAGE, c } });
      expect(result.error).toBeTruthy();
      expect(result.shares.size).toBe(0);
    }
  });
});

describe("equal share preview in server order", () => {
  it.each([
    ["100.000", "VND", ["33334", "33333", "33333"]],
    ["10.01", "USD", ["3.34", "3.34", "3.33"]],
    ["0.01", "USD", ["0.01", "0.00", "0.00"]],
    ["999999999999.98", "USD", ["333333333333.33", "333333333333.33", "333333333333.32"]],
  ] as const)("divides %s %s without floating point rounding", (amount, currency, expected) => {
    const shares = previewShares(amount, currency, ["c", "a", "b"]);
    expect([...shares.keys()]).toEqual(["c", "a", "b"]);
    expect([...shares.values()]).toEqual(expected);
  });

  it("does not preview invalid input or divide by zero", () => {
    expect(previewShares("100", "VND", []).size).toBe(0);
    expect(previewShares("10.01", "VND", ["a"]).size).toBe(0);
    expect(previewShares("0.00", "USD", ["a"]).size).toBe(0);
  });
});

describe("Phase 4 acceptance amounts", () => {
  it("splits 10.000 VND equally with the extra unit first in saved order", () => {
    const shares = previewShares("10.000", "VND", ["captain", "an", "binh"]);
    expect([...shares.values()]).toEqual(["3334", "3333", "3333"]);
  });

  it("splits 10.01 USD by 25%, 37.5% and 37.5% to the exact cent", () => {
    const draft = {
      ...initialSplit(), mode: "PERCENTAGE", PERCENTAGE: { captain: "25", an: "37.5", binh: "37.5" },
    } as const;
    const result = previewSplit("10.01", "USD", ["captain", "an", "binh"], draft);
    expect([...result.shares.values()]).toEqual(["2.50", "3.76", "3.75"]);
    const cents = [...result.shares.values()].reduce((sum, value) => sum + Math.round(Number(value) * 100), 0);
    expect(cents).toBe(1001);
  });
});

describe("editing a group with saved former participants", () => {
  const member = (id: string, role: TripMemberItem["role"] = "MEMBER"): TripMemberItem => ({
    membership_id: `m-${id}`, role, joined_at: "2026-05-01T00:00:00Z",
    user: { id, display_name: id, identify_tag: null, avatar_url: null },
  });
  // Active roster in join order; B paid and left, D left without paying. B still collects.
  const roster = [member("a", "CAPTAIN"), member("c")];
  const expense = buildExpenseDetailResponse({
    total_amount: "70001",
    collector: { id: "b", display_name: "b", identify_tag: null },
    // The saved order differs from the canonical order on purpose.
    participants: ["b", "a", "d"].map((user_id) => buildExpenseParticipantContribution({
      user_id, display_name: user_id, contributed_amount: user_id === "b" ? "35000" : "0",
    })),
  });
  const select = (...ids: string[]) => expenseSelection(roster, expense, new Set(ids), "b");

  it("keeps the saved order when the group is unchanged", () => {
    expect(select("d", "b", "a")).toMatchObject({ changed: false, ids: ["b", "a", "d"], error: null });
  });

  it("places retained former members after active members, as the server does", () => {
    const added = select("a", "b", "c", "d");
    expect(added).toMatchObject({ changed: true, ids: ["a", "c", "b", "d"], error: null });
    // The extra unit goes to the first active member, not the former collector.
    expect([...previewSplit("70001", "VND", added.ids, initialSplit()).shares]).toEqual([
      ["a", "17501"], ["c", "17500"], ["b", "17500"], ["d", "17500"],
    ]);
    expect(select("a", "b", "c")).toMatchObject({ ids: ["a", "c", "b"], error: null });
  });

  it("still keeps the payer and the collector", () => {
    expect(select("a", "c", "d").error).toBe("Keep b in the split or correct their contribution first.");
    expect(expenseSelection(roster, expense, new Set(["a", "b", "c"]), "a").error).toBeNull();
    expect(expenseSelection(roster, expense, new Set(["a", "b"]), "c").error)
      .toBe("Include the collector in the split or choose another collector.");
  });
});
