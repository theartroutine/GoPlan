import { expenseTitleError } from "./expense-title";
import { normalizeExpenseMoneyInput } from "./expenses-money";
import { isZeroDecimalTripCurrency, TRIP_CURRENCY_OPTIONS } from "./money";

const totalLabel = /^(?:grand total|total(?: due| amount)?|amount due|balance due|tong(?: cong| tien(?: thanh toan)?)?|thanh toan|khach can tra|phai tra)\b/;
const adjustments = /\b(?:sub\s*total|tax|vat|discount|tip|service|thue|giam gia|tam tinh|chiet khau)\b/;
const symbols = new Map([["₫", "VND"], ["đ", "VND"], ["vnd", "VND"], ["€", "EUR"], ["£", "GBP"], ["₩", "KRW"], ["฿", "THB"]]);
const currencyPattern = new RegExp(
  `(?<!\\p{L})(?:${TRIP_CURRENCY_OPTIONS.map(({ code }) => code).join("|")}|vnđ|đ)(?!\\p{L})|[₫€£₩฿$¥]`, "giu",
);

function fold(line: string) {
  return line.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

function readAmount(raw: string, currency: string) {
  let value = raw.trim();
  if (!isZeroDecimalTripCurrency(currency) && /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(value)) {
    value = value.replaceAll(".", "").replace(",", ".");
  }
  if (!/^\d+(?:[., ]\d+)*$/.test(value)) return null;
  const amount = normalizeExpenseMoneyInput(value, currency).value;
  if (!amount || amount.split(".")[0].length > 12 || !/[1-9]/.test(amount)) return null;
  return amount;
}

// Only suggest a labeled payable total. Never sum items or guess from the largest number.
export function readReceipt(text: string, tripCurrency: string) {
  const lines = text.slice(0, 16000).split(/\r?\n/).map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  const totals = lines.filter((line) => totalLabel.test(fold(line)));
  const codes = new Set<string>();
  for (const match of lines.join("\n").match(currencyPattern) ?? []) {
    const code = match.toLowerCase();
    codes.add(code === "vnđ" ? "VND" : symbols.get(code) ?? match.toUpperCase());
  }
  const warnings: string[] = [];
  const first = lines[0] ?? "";
  const title = !expenseTitleError(first) && /\p{L}{3}/u.test(first) &&
    !totalLabel.test(fold(first)) && !adjustments.test(fold(first)) &&
    !/\b(?:receipt|invoice|hoa don|date|ngay)\b/.test(fold(first)) && !/[@:/]|\d{5}/.test(first) ? first : "";
  if (!title) warnings.push("Check the merchant and enter an expense name.");
  if (lines.some((line) => adjustments.test(fold(line)))) {
    warnings.push("Check tax, tips and discounts against the final total.");
  }
  const sameCurrency = codes.size === 1 && codes.has(tripCurrency);
  if (!sameCurrency) {
    warnings.push(`Receipt currency: ${[...codes].join(" / ") || "unknown"}. Enter the amount paid in ${tripCurrency}. No conversion applied.`);
  }
  let amount = "";
  if (totals.length > 1) {
    warnings.push("Multiple totals found. Enter the final amount you paid.");
  } else if (sameCurrency) {
    const line = totals[0] ?? "";
    const numbers = line.split(currencyPattern).filter((part) => /\d/.test(part));
    if (numbers.length === 1) {
      const raw = fold(line.replace(currencyPattern, "")).replace(totalLabel, "").replace(/^\s*:?\s*/, "");
      amount = readAmount(raw, tripCurrency) ?? "";
    }
    if (!amount) warnings.push("No clear total. Enter the amount you paid.");
  }
  return { title, amount, warnings };
}
