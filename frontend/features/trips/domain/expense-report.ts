import { splitLabel } from "./expense-split";
import { toMinorUnits } from "./expenses-money";
import type { ExpensePerson, ExpenseReport, SettlementTransfer } from "./expenses-types";

export function transferStatus(transfer: SettlementTransfer) {
  if (transfer.recipient_confirmed_at) return "Received";
  return transfer.payer_marked_sent_at ? "Awaiting confirmation" : "Not sent";
}

export function reportName(person: ExpensePerson) {
  return person.identify_tag ? `${person.display_name} (${person.identify_tag})` : person.display_name;
}

const columns = [
  "Record", "Currency", "Expense", "Split", "Collector", "Cost", "Collected", "Missing", "Surplus",
  "Traveler", "Tag", "Membership", "Share", "Contributed", "Surplus held", "Net",
  "Payer", "Recipient", "Transfer amount", "Transfer status",
] as const;

type Row = Partial<Record<typeof columns[number], string>>;

export function sharePercent(share: string, total: string) {
  // Both values have the same currency. Convert to hundredths for the ratio.
  const cost = toMinorUnits(total, false);
  if (!cost) return 0;
  return Number((toMinorUnits(share, false) * BigInt(1000) + cost / BigInt(2)) / cost) / 10;
}

function quoted(value: string) {
  // Quoting alone doesn't stop spreadsheets from evaluating a formula.
  const formula = /^[\p{White_Space}\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(value) || /^[\t\r\n]/.test(value);
  return `"${formula ? "'" : ""}${value.replaceAll('"', '""')}"`;
}

export function expenseReportCsv(report: ExpenseReport) {
  const lines = [columns.join(",")];
  function append(fields: Row) {
    fields.Currency = report.currency_code;
    lines.push(columns.map((key) => {
      const value = fields[key];
      if (!value) return "";
      // Net is the only signed numeric column. A numeric-looking name is still untrusted text.
      if (key === "Net" && /^-?\d+(?:\.\d{1,2})?$/.test(value)) return value;
      return quoted(value);
    }).join(","));
  }

  // Disjoint amount columns keep transfers and aggregate shares out of the cost sum.
  for (const row of report.expenses) {
    append({
      Record: "Expense", Expense: row.title, Split: splitLabel[row.split_mode], Collector: reportName(row.collector),
      Cost: row.total_amount, Collected: row.paid_amount, Missing: row.missing_amount, Surplus: row.surplus_amount,
    });
  }
  for (const row of report.people) {
    append({
      Record: "Person", Traveler: row.display_name, Tag: row.identify_tag ?? "",
      Membership: row.former ? "Former" : "Active", Share: row.share_amount,
      Contributed: row.contributed_amount, "Surplus held": row.surplus_held, Net: row.net_amount,
    });
  }
  for (const transfer of report.settlement?.transfers ?? []) {
    append({
      Record: "Transfer", Payer: reportName(transfer.payer), Recipient: reportName(transfer.recipient),
      "Transfer amount": transfer.amount, "Transfer status": transferStatus(transfer),
    });
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
