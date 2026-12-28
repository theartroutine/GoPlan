"use client";

import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import Link from "next/link";
import { memo, useState } from "react";

import { expenseReportCsv, reportName, sharePercent, transferStatus } from "@/features/trips/domain/expense-report";
import { splitLabel } from "@/features/trips/domain/expense-split";
import { formatExpenseMoney, getExpenseStatusLabel } from "@/features/trips/domain/expenses-money";
import type { ExpenseReport } from "@/features/trips/domain/expenses-types";
import { triggerBrowserDownload } from "@/features/trips/infrastructure/download-file";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { useExpenseReportData } from "@/features/trips/presentation/trip-tab-data";
import { Button } from "@/shared/ui/button";

function Amount({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

const ReportSummary = memo(function ReportSummary({ report }: { report: ExpenseReport }) {
  const { summary, people, settlement, currency_code: currency } = report;
  const money = (value: string) => formatExpenseMoney(value, currency);
  const transfers = settlement?.transfers ?? [];
  const received = transfers.filter((row) => row.recipient_confirmed_at).length;

  return (
    <>
      <section aria-label="Trip totals" className="rounded-xl border bg-card p-4 sm:p-5">
        <p className="text-xs font-medium text-muted-foreground">Total spending · {currency}</p>
        <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">{money(summary.total_amount)}</p>
        <dl className="mt-4 grid grid-cols-3 gap-3 border-t pt-3">
          <Amount label="Collected" value={money(summary.paid_amount)} />
          <Amount label="Missing" value={money(summary.missing_amount)} />
          <Amount label="Surplus" value={money(summary.surplus_amount)} />
        </dl>
      </section>

      <section aria-labelledby="people-heading" className="space-y-2">
        <h2 id="people-heading" className="text-lg font-semibold">By traveler</h2>
        <p className="max-w-prose text-muted-foreground">
          Net is contributions minus share and surplus held. Positive means money to receive, negative means money to pay.
          {" "}{settlement ? "These balances were fixed at settlement." : "Balances are provisional until settlement."}
        </p>
        <ul className="divide-y rounded-xl border bg-card">
          {people.map((person) => {
            const percent = sharePercent(person.share_amount, summary.total_amount);
            return (
              <li key={person.user_id} className="grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)] md:items-center">
                <div>
                  <p className="font-semibold">{person.display_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {person.identify_tag} {person.former && "(Former member)"}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <div aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-sky-600" style={{ width: `${percent}%` }} />
                    </div>
                    <span className="text-xs tabular-nums">{percent}% <span className="sr-only">of trip spending</span></span>
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Amount label="Share" value={money(person.share_amount)} />
                  <Amount label="Contributed" value={money(person.contributed_amount)} />
                  <Amount label="Surplus held" value={money(person.surplus_held)} />
                  <Amount label="Net" value={money(person.net_amount)} />
                </dl>
              </li>
            );
          })}
        </ul>
      </section>

      {settlement && (
        <section aria-label="Settlement progress" className="space-y-2">
          <h2 className="text-lg font-semibold">Settlement transfers</h2>
          <p className="text-muted-foreground">
            {transfers.length ? `${received} of ${transfers.length} received. Transfers do not change spending or net balances.`
              : "No transfers needed."}
          </p>
          {transfers.length > 0 && (
            <ul className="divide-y rounded-xl border bg-card">
              {transfers.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                  <p>{reportName(row.payer)} to {reportName(row.recipient)}</p>
                  <p className="font-semibold tabular-nums">
                    {money(row.amount)} <span className="text-xs font-normal text-muted-foreground">· {transferStatus(row)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
});

function Report({ report, expanded, onExpand }: {
  report: ExpenseReport;
  expanded: boolean;
  onExpand: (open: boolean) => void;
}) {
  const { expenses, currency_code: currency } = report;
  const money = (value: string) => formatExpenseMoney(value, currency);

  if (!expenses.length) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-sm">
        No expenses to report yet. Recorded expenses and approved proposals will appear here.
      </p>
    );
  }

  return (
    <div className="space-y-5 wrap-anywhere text-sm">
      <ReportSummary report={report} />

      <details open={expanded} onToggle={(event) => onExpand(event.currentTarget.open)}
        className="rounded-xl border bg-card px-4">
        <summary className="cursor-pointer py-4 font-semibold">Included expenses ({expenses.length})</summary>
        <ul className="divide-y border-t">
          {expanded && expenses.map((row) => (
            <li key={row.id} className="grid gap-3 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)]">
              <div>
                <p className="font-semibold">{row.title}</p>
                <p className="text-xs text-muted-foreground">{splitLabel[row.split_mode]} · {getExpenseStatusLabel(row.status)}</p>
                <p className="text-xs text-muted-foreground">Collector · {reportName(row.collector)}</p>
              </div>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Amount label="Cost" value={money(row.total_amount)} />
                <Amount label="Collected" value={money(row.paid_amount)} />
                <Amount label="Missing" value={money(row.missing_amount)} />
                <Amount label="Surplus" value={money(row.surplus_amount)} />
              </dl>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function ExpenseReportPage() {
  const { tripId, data: trip } = useTripContext();
  const { data, preview, loading, error, reload, refreshForDownload } = useExpenseReportData();
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [feedback, setFeedback] = useState("");
  const checking = preview || loading;
  const ready = !checking && !error && data;

  async function download() {
    if (!ready || exporting) return;
    setExporting(true);
    setFeedback("");
    try {
      const fresh = await refreshForDownload();
      if (!fresh || !fresh.expenses.length) {
        setFeedback("Download interrupted. Review the latest report and try again.");
        return;
      }
      const csv = new Blob([expenseReportCsv(fresh)], { type: "text/csv;charset=utf-8" });
      triggerBrowserDownload(csv, `goplan-expenses-${tripId}.csv`);
    } catch {
      setFeedback("Could not save the CSV. Try again.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href={`/trips/${tripId}/expenses`} prefetch={false}
        className="inline-flex min-h-11 items-center gap-1 text-sm font-medium hover:underline">
        <ArrowLeft className="size-4" aria-hidden="true" />Back to Expenses
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="trip-page-title">Expense report</h1>
          <p className="mt-1 wrap-anywhere text-sm text-muted-foreground">{trip?.trip.name} · All recorded expenses</p>
        </div>
        <Button className="min-h-11" onClick={() => void download()} disabled={!ready || !ready.expenses.length || exporting}>
          <Download aria-hidden="true" />{exporting ? "Preparing CSV…" : "Download CSV"}
        </Button>
      </header>
      {checking ? (
        <p role="status" className="text-sm text-muted-foreground">Checking report…</p>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border p-4 text-sm">
          {error}
          <Button className="min-h-11" variant="outline" onClick={() => { setFeedback(""); void reload(); }}>
            <RefreshCw aria-hidden="true" />Retry report
          </Button>
        </div>
      ) : ready && (
        <>
          {feedback && <p role="alert" className="text-sm text-destructive">{feedback}</p>}
          <Report report={ready} expanded={expanded} onExpand={setExpanded} />
        </>
      )}
    </div>
  );
}
