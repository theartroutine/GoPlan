import { describe, expect, it } from "vitest";

import { previewShares } from "./expense-split";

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
