import { expect, it } from "vitest";
import { readReceipt } from "./receipt";

it.each([
  ["TỔNG CỘNG: 123.456.789 ₫", "VND", "123456789"],
  ["Tổng tiền thanh toán 150 000 VNĐ", "VND", "150000"],
  ["TOTAL VND 101,000", "VND", "101000"],
  ["Grand total 1.234,56 EUR", "EUR", "1234.56"],
  ["Amount due USD 999,999,999,999.99", "USD", "999999999999.99"],
])("reads %s without floating point", (line, currency, amount) => {
  const result = readReceipt(`Quán Mây\nSubtotal 100\nVAT 12\nDiscount 3\n${line}`, currency);
  expect(result).toMatchObject({ title: "Quán Mây", amount });
  expect(result.warnings.join()).toContain("tax");
});

it.each([
  "", "TOTAL VND 12.50", "TOTAL 200", "TOTAL USD 10", "TOTAL -100 VND",
  "TOTAL 100 VND\nTOTAL 90 VND", "Tạm tính VND 100\nGiảm giá 5", "TOTAL VND 1O0",
  "TOTAL 12 VND 300", "TOTAL VND 1000000000000", "TOTAL VND 0", "TOTAL VND 123\nUSD 1",
])("leaves an uncertain amount empty for %s", (text) => {
  const result = readReceipt(text, "VND");
  expect(result.amount).toBe("");
  expect(result.warnings.length).toBeGreaterThan(0);
});

it("does not clip a long name or copy a receipt number", () => {
  for (const first of ["Hóa đơn 12345", "ế".repeat(121), "Card 99999999"]) {
    expect(readReceipt(first, "VND").title).toBe("");
  }
});

it("distinguishes a standalone dong marker from Vietnamese words", () => {
  expect(readReceipt("HÓA ĐƠN\nTổng cộng 120.000", "VND").amount).toBe("");
  expect(readReceipt("Quán Đỏ\nTOTAL 12.99 USD", "USD").amount).toBe("12.99");
  expect(readReceipt("Quán Đỏ\nTổng cộng 120.000đ", "VND").amount).toBe("120000");
});

it("never joins numbers across a currency marker", () => {
  expect(readReceipt("TOTAL 12VND300", "VND").amount).toBe("");
});
