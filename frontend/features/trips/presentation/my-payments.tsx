"use client";

import { ArrowDownLeft, ArrowUpRight, CheckCircle2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { useAuth } from "@/features/auth/application/auth-context";
import { getExpenseErrorStatus } from "@/features/trips/domain/expenses-errors";
import {
  formatExpenseMoney,
  getSettlementTransferRoleState,
} from "@/features/trips/domain/expenses-money";
import type { MyPayment, MyPaymentsPage } from "@/features/trips/domain/expenses-types";
import {
  confirmSettlementTransferReceived,
  getMyPayments,
  markSettlementTransferSent,
} from "@/features/trips/infrastructure/expenses-api";
import { TransferActionDialog } from "@/features/trips/presentation/settlement-panel";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

const PAGE_SIZE = 10;

function paymentStatus(role: ReturnType<typeof getSettlementTransferRoleState>) {
  if (role.isReceived) return "Received";
  if (!role.isSent) return role.isPayer ? "Not sent" : "Waiting for sender";
  return role.isRecipient
    ? "Sent. Confirm only after the money arrives."
    : "Sent. Waiting for receipt.";
}

export function MyPayments() {
  const { user } = useAuth();
  return user ? <PaymentList key={user.id} viewerId={user.id} /> : null;
}

function PaymentList({ viewerId }: { viewerId: string }) {
  const [request, setRequest] = useState({ offset: 0 });
  const [page, setPage] = useState<MyPaymentsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const loading = !page && !failed;
  const busy = loading || pendingId !== null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getMyPayments(request.offset, PAGE_SIZE, signal).then(
      (data) => {
        if (signal.aborted) return;
        // A reopened settlement can remove the last item on this page.
        if (request.offset && !data.results.length) {
          setRequest({ offset: 0 });
          return;
        }
        setPage(data);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [request]);

  function load(offset: number, message = "") {
    setNotice(message);
    setFailed(false);
    setPage(null);
    setRequest({ offset });
  }

  async function confirm(payment: MyPayment, action: "sent" | "received") {
    if (busy) return;
    setPendingId(payment.id);
    setNotice("");
    let message = "";
    try {
      const update = action === "sent" ? markSettlementTransferSent : confirmSettlementTransferReceived;
      await update(payment.trip_id, payment.id);
    } catch (error) {
      message = getExpenseErrorStatus(error) === 404
        ? "This payment is no longer available. Check the updated list."
        : "We couldn't verify the update. Check the payment status before trying again.";
    } finally {
      setPendingId(null);
      load(request.offset, message);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Settlement transfers</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Includes trips you left. Send money outside GoPlan, then confirm it here.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => load(request.offset)}>
          <RefreshCw /> Refresh
        </Button>
      </div>
      {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
      {loading && <div className="flex items-center gap-2"><Spinner /> Loading payments…</div>}
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          Could not load payments.
          <Button variant="outline" onClick={() => load(request.offset)}>Try again</Button>
        </div>
      )}
      {page && (
        <>
          {page.count === 0 && (
            <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
              No payments yet. Your transfers will appear here when a trip settlement is finalized.
            </p>
          )}
          {page.results.map((payment) => {
            const role = getSettlementTransferRoleState(payment, viewerId);
            const person = role.isPayer ? payment.recipient : payment.payer;
            const Direction = role.isPayer ? ArrowUpRight : ArrowDownLeft;
            const formatted = formatExpenseMoney(payment.amount, payment.currency_code);
            const amount = `${formatted} ${payment.currency_code}`;
            const action = role.canMarkSent ? "sent" : role.canConfirmReceived ? "received" : null;
            return (
              <article key={payment.id} className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
                <h3 className="text-sm font-medium wrap-anywhere text-muted-foreground">{payment.trip_name}</h3>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <Direction className="mt-0.5 size-5 shrink-0 text-primary" />
                    <div className="wrap-anywhere">
                      <p className="font-semibold">{role.isPayer ? "To" : "From"} {person.display_name}</p>
                      <p className="text-xs text-muted-foreground">{person.identify_tag}</p>
                    </div>
                  </div>
                  <p className="text-lg font-semibold tabular-nums">{amount}</p>
                </div>
                <div className="grid gap-3 border-t pt-3 sm:grid-cols-[1fr_auto] sm:items-center">
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    {role.isReceived && <CheckCircle2 className="size-4 text-emerald-600" />}
                    {paymentStatus(role)}
                  </p>
                  {pendingId === payment.id ? (
                    <div className="flex items-center gap-2 text-sm"><Spinner /> Updating…</div>
                  ) : action && (
                    <TransferActionDialog
                      action={action}
                      context={`${payment.trip_name} · ${amount}`}
                      transfer={payment}
                      disabled={busy}
                      onConfirm={() => void confirm(payment, action)}
                    />
                  )}
                </div>
              </article>
            );
          })}
          {page.count > PAGE_SIZE && (
            <nav aria-label="Payments" className="flex items-center justify-between gap-2 text-sm">
              <Button
                variant="outline"
                disabled={busy || !request.offset}
                onClick={() => load(request.offset - PAGE_SIZE)}
              >
                Previous
              </Button>
              {request.offset + 1} to {request.offset + page.results.length} of {page.count}
              <Button
                variant="outline"
                disabled={busy || request.offset + PAGE_SIZE >= page.count}
                onClick={() => load(request.offset + PAGE_SIZE)}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
