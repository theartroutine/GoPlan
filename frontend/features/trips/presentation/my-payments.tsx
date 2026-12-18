"use client";

import { ArrowDownLeft, ArrowUpRight, CheckCircle2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/features/auth/application/auth-context";
import { getExpenseErrorStatus } from "@/features/trips/domain/expenses-errors";
import {
  formatPaymentMoney,
  getSettlementTransferRoleState,
} from "@/features/trips/domain/expenses-money";
import type { MyPayment, MyPaymentsPage } from "@/features/trips/domain/expenses-types";
import {
  confirmSettlementTransferReceived,
  getMyPayments,
  markSettlementTransferSent,
} from "@/features/trips/infrastructure/expenses-api";
import { TransferActionDialog } from "@/features/trips/presentation/settlement-panel";
import { readFailure, type ReadFailure } from "@/shared/http/read-failure";
import { cn } from "@/shared/lib/utils";
import { confirmedAuthLoss } from "@/shared/offline/session";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Spinner } from "@/shared/ui/spinner";

const PAGE_SIZE = 10;

type LoadMode = "initial" | "refresh" | "paginate" | "recheck";
type RecheckReason = "saved" | "stale" | "uncertain";
type UncertainAction = {
  paymentId: string;
  action: "sent" | "received";
};

type LoadRequest = {
  id: number;
  offset: number;
  mode: LoadMode;
  preserveRows: boolean;
  recheckAfter?: RecheckReason;
  uncertainAction?: UncertainAction;
};

type LoadError = {
  reason: ReadFailure;
  offset: number;
  mode: LoadMode;
  recheckAfter?: RecheckReason;
  uncertainAction?: UncertainAction;
};

type LoadedPage = {
  data: MyPaymentsPage;
  offset: number;
};

function paymentStatus(role: ReturnType<typeof getSettlementTransferRoleState>) {
  if (role.isReceived) return "Received";
  if (!role.isSent) return role.isPayer ? "Not sent" : "Waiting for sender";
  return role.isRecipient
    ? "Sent. Confirm only after the money arrives."
    : "Sent. Waiting for receipt.";
}

function loadErrorMessage(error: LoadError, hasPreservedRows: boolean): string {
  if (error.reason === "unavailable") {
    return "Payments are unavailable right now. Sign in again or reload to check access.";
  }

  const throttledSuffix = error.reason === "throttled" ? " Please wait before trying again." : "";

  if (error.mode === "refresh" && hasPreservedRows) {
    return error.reason === "throttled"
      ? "Could not refresh payments right now. Please wait before trying again. Showing the last loaded list."
      : "Could not refresh payments. Showing the last loaded list; refresh before confirming a payment.";
  }

  if (error.mode === "recheck") {
    return error.recheckAfter === "saved"
      ? `Your payment update was saved, but we couldn't refresh the list.${throttledSuffix}`
      : `Could not refresh payments to verify the latest status.${throttledSuffix}`;
  }

  return `Could not load payments.${throttledSuffix}`;
}

export function MyPayments() {
  const { user } = useAuth();
  return user ? <PaymentList key={user.id} viewerId={user.id} /> : null;
}

function PaymentList({ viewerId }: { viewerId: string }) {
  const nextRequestIdRef = useRef(1);
  const mutatingRef = useRef(false);
  const mountedRef = useRef(true);

  const [request, setRequest] = useState<LoadRequest | null>(() => ({
    id: 1,
    offset: 0,
    mode: "initial",
    preserveRows: false,
  }));
  const [page, setPage] = useState<LoadedPage | null>(null);
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetching = request !== null;
  const initialLoading = fetching && page === null;
  const refreshing = fetching && page !== null;
  const unavailable = loadError?.reason === "unavailable";
  const busy = fetching || pendingId !== null;
  const actionsDisabled = busy || loadError !== null;

  function startLoad(
    offset: number,
    mode: LoadMode,
    options: {
      notice?: string;
      preserveRows?: boolean;
      recheckAfter?: RecheckReason;
      uncertainAction?: UncertainAction;
    } = {},
  ) {
    const preserveRows = options.preserveRows ?? false;
    if (options.notice !== undefined) setNotice(options.notice);
    setLoadError(null);
    if (!preserveRows) setPage(null);
    const id = ++nextRequestIdRef.current;
    setRequest({
      id,
      offset,
      mode,
      preserveRows,
      recheckAfter: options.recheckAfter,
      uncertainAction: options.uncertainAction,
    });
  }

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;

    getMyPayments(request.offset, PAGE_SIZE, signal).then(
      (data) => {
        if (signal.aborted) return;
        // A reopened settlement can remove the last item on this page.
        if (request.offset > 0 && data.results.length === 0) {
          setPage(null);
          setLoadError(null);
          const id = ++nextRequestIdRef.current;
          setRequest({
            id,
            offset: 0,
            mode: request.mode === "recheck" ? "recheck" : "paginate",
            preserveRows: false,
            recheckAfter: request.recheckAfter,
            uncertainAction: request.uncertainAction,
          });
          return;
        }
        if (request.recheckAfter === "uncertain" && request.uncertainAction) {
          const verified = data.results.find((item) => item.id === request.uncertainAction?.paymentId);
          const applied = verified && (
            request.uncertainAction.action === "sent"
              ? Boolean(verified.payer_marked_sent_at)
              : Boolean(verified.recipient_confirmed_at)
          );
          if (applied) setNotice("");
        }
        setPage({ data, offset: request.offset });
        setLoadError(null);
        setRequest(null);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const reason = readFailure(error);
        if (reason === "unavailable") {
          setPage(null);
          setNotice("");
          setLoadError({
            reason: "unavailable",
            offset: request.offset,
            mode: request.mode,
            recheckAfter: request.recheckAfter,
            uncertainAction: request.uncertainAction,
          });
          setRequest(null);
          return;
        }
        if (!request.preserveRows) setPage(null);
        setLoadError({
          reason,
          offset: request.offset,
          mode: request.mode,
          recheckAfter: request.recheckAfter,
          uncertainAction: request.uncertainAction,
        });
        setRequest(null);
      },
    );

    return () => controller.abort();
  }, [request]);

  function refresh() {
    if (busy || unavailable) return;
    if (page !== null) {
      startLoad(page.offset, "refresh", { notice: "", preserveRows: true });
      return;
    }
    if (loadError) {
      startLoad(loadError.offset, loadError.mode, {
        preserveRows: false,
        recheckAfter: loadError.recheckAfter,
        uncertainAction: loadError.uncertainAction,
      });
      return;
    }
    startLoad(0, "initial", { notice: "", preserveRows: false });
  }

  function retry() {
    if (busy || !loadError || loadError.reason === "unavailable") return;
    const preserveRows = loadError.mode === "refresh" && page !== null;
    startLoad(loadError.offset, loadError.mode, {
      preserveRows,
      recheckAfter: loadError.recheckAfter,
      uncertainAction: loadError.uncertainAction,
    });
  }

  async function confirm(payment: MyPayment, action: "sent" | "received") {
    if (actionsDisabled || mutatingRef.current) return;
    mutatingRef.current = true;
    const currentOffset = page?.offset ?? 0;
    setPendingId(payment.id);
    setNotice("");
    setLoadError(null);

    try {
      const update = action === "sent" ? markSettlementTransferSent : confirmSettlementTransferReceived;
      await update(payment.trip_id, payment.id);
      if (!mountedRef.current) return;
      startLoad(currentOffset, "recheck", {
        notice: "",
        preserveRows: false,
        recheckAfter: "saved",
      });
    } catch (error) {
      if (!mountedRef.current) return;
      if (confirmedAuthLoss(error)) {
        setPage(null);
        setNotice("");
        setRequest(null);
        setLoadError({ reason: "unavailable", offset: 0, mode: "recheck" });
        return;
      }
      const isStale = getExpenseErrorStatus(error) === 404;
      startLoad(currentOffset, "recheck", {
        notice: isStale
          ? "This payment is no longer available. Check the updated list."
          : "We couldn't verify the update. Check the payment status before trying again.",
        preserveRows: false,
        recheckAfter: isStale ? "stale" : "uncertain",
        uncertainAction: isStale ? undefined : { paymentId: payment.id, action },
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setPendingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[1.375rem] leading-[1.3] font-semibold">Settlement transfers</h2>
          <p className="mt-1 text-[0.9375rem] leading-[1.55] text-muted-foreground">
            Includes trips you left. Send money outside GoPlan, then confirm it here.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 shrink-0 sm:min-h-9"
          disabled={busy || unavailable}
          aria-busy={refreshing}
          onClick={refresh}
        >
          <RefreshCw aria-hidden="true" className={cn("size-4", refreshing && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {refreshing && (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Refreshing payments…
        </div>
      )}

      {notice && (
        <FormErrorBanner>
          <p className="font-medium text-foreground">{notice}</p>
        </FormErrorBanner>
      )}

      {loadError && (
        <FormErrorBanner>
          <div className="flex flex-wrap items-center justify-between gap-3 text-foreground">
            <p className="min-w-44 flex-1 text-[0.9375rem] font-medium">
              {loadErrorMessage(loadError, page !== null)}
            </p>
            {loadError.reason !== "unavailable" && (
              <div className="flex flex-wrap items-center gap-2">
                {loadError.mode === "paginate" && loadError.offset > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 sm:min-h-9"
                    disabled={busy}
                    onClick={() => startLoad(0, "paginate", { notice: "", preserveRows: false })}
                  >
                    Back to first page
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 sm:min-h-9"
                  disabled={busy}
                  onClick={retry}
                >
                  Try again
                </Button>
              </div>
            )}
          </div>
        </FormErrorBanner>
      )}

      {initialLoading && (
        <div role="status" className="flex items-center gap-2 py-4 text-[0.9375rem] text-muted-foreground">
          <Spinner />
          {request.mode === "recheck" ? "Checking updated payments…" : "Loading payments…"}
        </div>
      )}

      {page && (
        <div aria-busy={refreshing} className="space-y-4">
          {page.data.count === 0 && (
            <p className="rounded-xl border border-dashed border-border bg-card/50 p-8 text-center text-[0.9375rem] text-muted-foreground">
              No payments yet. Your transfers will appear here when a trip settlement is finalized.
            </p>
          )}
          {page.data.results.map((payment) => {
            const role = getSettlementTransferRoleState(payment, viewerId);
            const person = role.isPayer ? payment.recipient : payment.payer;
            const Direction = role.isPayer ? ArrowUpRight : ArrowDownLeft;
            const amount = formatPaymentMoney(payment.amount, payment.currency_code);
            const action = role.canMarkSent ? "sent" : role.canConfirmReceived ? "received" : null;
            const id = `payment-${payment.id}`;
            return (
              <article key={payment.id} className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5">
                <h3 id={`${id}-trip`} className="text-[0.8125rem] font-medium wrap-anywhere text-muted-foreground">
                  {payment.trip_name}
                </h3>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
                  <div className="flex min-w-0 flex-[1_1_11rem] items-start gap-2.5">
                    <Direction aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-foreground/75" />
                    <div className="min-w-0 wrap-anywhere">
                      <p id={`${id}-who`} className="text-[0.9375rem] leading-snug font-semibold">
                        {role.isPayer ? "To" : "From"} {person.display_name}
                      </p>
                      {person.identify_tag && (
                        <p className="text-[0.8125rem] text-muted-foreground">{person.identify_tag}</p>
                      )}
                    </div>
                  </div>
                  <p id={`${id}-amount`} className="ml-auto max-w-full text-right text-lg leading-snug font-semibold tabular-nums wrap-anywhere">
                    {amount}
                  </p>
                </div>
                <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-[1fr_auto] sm:items-center">
                  <p
                    className={cn(
                      "flex items-center gap-2 text-[0.9375rem]",
                      role.isReceived
                        ? "font-medium text-emerald-800 dark:text-emerald-400"
                        : "text-muted-foreground",
                    )}
                  >
                    {role.isReceived && (
                      <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    )}
                    {paymentStatus(role)}
                  </p>
                  {pendingId === payment.id ? (
                    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Spinner className="size-4" /> Updating…
                    </div>
                  ) : action && (
                    <TransferActionDialog
                      action={action}
                      context={`${payment.trip_name} · ${amount}`}
                      describedBy={`${id}-trip ${id}-who ${id}-amount`}
                      transfer={payment}
                      disabled={actionsDisabled}
                      onConfirm={() => void confirm(payment, action)}
                    />
                  )}
                </div>
              </article>
            );
          })}
          {page.data.count > PAGE_SIZE && (
            <nav aria-label="Payments" className="flex flex-wrap items-center justify-between gap-3 pt-1 text-sm">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 sm:min-h-9"
                disabled={busy || page.offset === 0}
                onClick={() => startLoad(Math.max(0, page.offset - PAGE_SIZE), "paginate", { notice: "", preserveRows: false })}
              >
                Previous
              </Button>
              <span className="tabular-nums text-muted-foreground">
                {page.offset + 1} to {page.offset + page.data.results.length} of {page.data.count}
              </span>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 sm:min-h-9"
                disabled={busy || page.offset + PAGE_SIZE >= page.data.count}
                onClick={() => startLoad(page.offset + PAGE_SIZE, "paginate", { notice: "", preserveRows: false })}
              >
                Next
              </Button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
}
