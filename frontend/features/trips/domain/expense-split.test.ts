import { describe, expect, it } from "vitest";

import { initialSplit, previewShares, previewSplit } from "./expense-split";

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
