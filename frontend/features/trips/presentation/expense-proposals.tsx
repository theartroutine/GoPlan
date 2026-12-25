"use client";

import { ChevronRight, RefreshCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ExpenseProposal, ProposalDecision } from "@/features/trips/domain/expense-proposals";
import { splitLabel } from "@/features/trips/domain/expense-split";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { formatAmountSum, formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import type { TripMemberItem } from "@/features/trips/domain/types";
import { decideProposal, listProposals } from "@/features/trips/infrastructure/expense-proposals-api";
import { ExpenseProposalForm } from "@/features/trips/presentation/expense-proposal-form";
import { useTripAttention } from "@/features/trips/presentation/trip-attention";
import { useTripDrafts } from "@/features/trips/presentation/trip-drafts";
import { useTripInvalidation } from "@/features/trips/presentation/trip-invalidation";
import { useTripListAccessCheck, useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { DATE_TIME_FIELDS, formatTripInstant } from "@/shared/utils/zoned-time";

type Props = {
  tripId: string;
  userId: string;
  members: TripMemberItem[];
  currencyCode: string;
  captain: boolean;
  locked: boolean;
  refreshing?: boolean;
  expenseIds?: string;
  onDraftChange?: (open: boolean) => void;
  draftOpen?: boolean;
  reloadDashboard: (options?: { keepHint?: boolean }) => Promise<void>;
  /** Trip IANA zone for absolute times. */
  timeZone?: string;
};

const statusLabels = { PENDING: "Pending", APPROVED: "Approved", REJECTED: "Rejected" };

export function ExpenseProposals({
  tripId, userId, members, currencyCode, captain, locked, reloadDashboard,
  refreshing, expenseIds, onDraftChange, draftOpen, timeZone,
}: Props) {
  const invalidate = useTripAttention()?.invalidate;
  const drafts = useTripDrafts();
  const checkAccess = useTripListAccessCheck();
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<ExpenseProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<ExpenseProposal | "new" | null>(null);
  const [feedback, setFeedback] = useState("");
  const previousLock = useRef(locked);
  useEffect(() => {
    if (locked !== previousLock.current) invalidate?.();
    previousLock.current = locked;
  }, [invalidate, locked]);

  const pending = items.filter((item) => item.status === "PENDING");
  const history = items.filter((item) => item.status !== "PENDING");

  useEffect(() => {
    // The fragment can arrive before the authorized dashboard mounts this section.
    if (window.location.hash !== "#proposals") return;
    const panel = document.getElementById("proposals");
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: "start" });
  }, []);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const result = await listProposals(tripId, controller.signal);
      if (controller.signal.aborted) return;
      setItems(result);
      setSelected((current) => current && current !== "new"
        ? result.find((item) => item.id === current.id) ?? null : current);
    } catch (error) {
      if (controller.signal.aborted) return;
      checkAccess(error);
      setFailed(true);
      setItems([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [checkAccess, tripId]);

  useEffect(() => {
    // Wait for Strict Mode to replay effects before starting the authorized read.
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void load();
    });
    return () => {
      disposed = true;
      request.current?.abort();
    };
  }, [load, expenseIds]);

  // Submissions and rejections stay private, so no hint announces them (#148).
  // Re-read when the trip reconciles after a reconnect or a return to the tab.
  useTripInvalidation((domain) => {
    // Restart even an in-flight read, which may predate the change.
    if (domain === "all") void load();
  });

  function saved(proposal: ExpenseProposal) {
    invalidate?.();
    request.current?.abort();
    setLoading(false);
    setFailed(false);
    onDraftChange?.(false);
    setSelected(null);
    setItems((current) => [proposal, ...current.filter((row) => row.id !== proposal.id)]);
    setFeedback(proposal.status === "PENDING" ? "Sent for captain review."
      : proposal.status === "APPROVED" ? "Approved. Payment recorded." : "Rejected. Balances unchanged.");
    if (proposal.status === "APPROVED") void reloadDashboard();
  }

  function row(proposal: ExpenseProposal) {
    return (
      <li key={proposal.id}>
        <button
          className="flex min-h-14 w-full items-center gap-3 py-2.5 text-left hover:bg-secondary/60 focus-visible:ring-2"
          type="button"
          onClick={() => setSelected(proposal)}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{proposal.title}</span>
            <span className="block truncate text-sm">
              {captain && `${proposal.proposer.display_name} · `}{statusLabels[proposal.status]}
            </span>
          </span>
          <span className="max-w-1/2 text-right font-semibold tabular-nums [overflow-wrap:anywhere]">
            {formatExpenseMoney(proposal.total_amount, proposal.currency_code)}
          </span>
          <ChevronRight className="size-4 shrink-0" />
        </button>
      </li>
    );
  }

  // A locked trip with nothing proposed has nothing to show or do here.
  if (locked && !loading && !failed && items.length === 0 && !selected) return null;

  return (
    <section id="proposals" tabIndex={-1} aria-label="Expense proposals" className="scroll-mt-28 space-y-2 rounded-xl border border-border bg-card p-5 text-[0.9375rem] outline-none">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">{captain ? "Expense proposals" : "My proposals"}</h2>
        <Button
          variant="ghost" size="icon-lg" className="any-pointer-coarse:size-11" aria-label="Refresh proposals" disabled={loading}
          onClick={() => { invalidate?.(); setFeedback(""); void load(); void reloadDashboard({ keepHint: true }); }}
        >
          <RefreshCcw className={loading ? "animate-spin" : ""} />
        </Button>
        {!captain && !locked && (
          <Button disabled={loading || failed} onClick={() => {
            setSelected("new");
            onDraftChange?.(true);
          }}>{drafts.has("proposal") ? "Resume proposal" : "Propose expense"}</Button>
        )}
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {locked && <p>Proposals are locked.</p>}
      {loading ? <p role="status">Loading proposals...</p> : failed ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert">Could not load proposals.</p>
          <Button variant="outline" onClick={() => void load()}>Retry proposals</Button>
        </div>
      ) : (
        <>
          <p>
            {pending.length
              ? `${pending.length} pending · ${pending.every((item) => item.currency_code === currencyCode)
                ? `${formatAmountSum(pending.map((item) => item.total_amount), currencyCode)} not counted yet`
                : "not counted yet"}`
              : "No pending proposals."}
          </p>
          {pending.length > 0 && <ul className="divide-y divide-border border-t border-border">{pending.map(row)}</ul>}
          {history.length > 0 && (
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-medium [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" />
                Decisions ({history.length})
              </summary>
              <ul className="divide-y divide-border border-t border-border">{history.map(row)}</ul>
            </details>
          )}
        </>
      )}
      {selected === "new" && draftOpen !== false && !captain && (
        <ExpenseProposalForm tripId={tripId} userId={userId} currencyCode={currencyCode}
          members={members} readOnly={locked || refreshing} onClose={() => {
            setSelected(null);
            onDraftChange?.(false);
          }} onSent={saved} />
      )}
      {selected && selected !== "new" && (
        <ProposalDetails proposal={selected} tripId={tripId} canReview={captain && !locked && !refreshing && !loading && !failed}
          timeZone={timeZone} onClose={() => setSelected(null)} onDecided={saved} />
      )}
    </section>
  );
}

function ProposalDetails({ proposal, tripId, canReview, timeZone, onClose, onDecided }: {
  proposal: ExpenseProposal;
  tripId: string;
  canReview: boolean;
  timeZone?: string;
  onClose: () => void;
  onDecided: (result: ExpenseProposal) => void;
}) {
  const [saving, setSaving] = useState<ProposalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkAccess = useTripWriteAccessCheck();
  const amount = formatExpenseMoney(proposal.total_amount, proposal.currency_code);
  const pending = proposal.status === "PENDING";
  const payer = proposal.proposer;
  const decidedAt = proposal.decided_at && formatTripInstant(proposal.decided_at, DATE_TIME_FIELDS, timeZone);

  async function decide(decision: ProposalDecision) {
    if (saving) return;
    setSaving(decision);
    setError(null);
    try {
      onDecided(await decideProposal(tripId, proposal.id, decision));
    } catch (err) {
      checkAccess(err, "role");
      setError(getExpenseErrorMessage(err, "Could not confirm the decision. Refresh proposals or try again."));
      setSaving(null);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent showCloseButton={!saving} className="text-sm [overflow-wrap:anywhere]">
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle>{proposal.title}</DialogTitle>
          <DialogDescription>
            {statusLabels[proposal.status]} · Submitted by {payer.display_name} {payer.identify_tag}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-muted-foreground">Reported payment ({proposal.currency_code})</span>
            <span className="text-xl font-semibold tabular-nums">{amount}</span>
          </div>
          {proposal.description && <p className="whitespace-pre-wrap">{proposal.description}</p>}
          <h3 className="pt-2 font-medium">{splitLabel[proposal.split_mode]} ({proposal.participants.length})</h3>
          <ul className="divide-y">
            {proposal.participants.map((person) => (
              <li key={person.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {person.display_name}{person.id === payer.id && " (payer)"}
                  <span className="block text-xs text-muted-foreground">{person.identify_tag}</span>
                </span>
                <span className="font-medium tabular-nums">{person.percentage && `${person.percentage}% · `}{formatExpenseMoney(person.share_amount, proposal.currency_code)}</span>
              </li>
            ))}
          </ul>
        </div>
        {pending ? (
          <p className="rounded-lg bg-muted p-3">
            Approval creates one expense and verifies that {payer.display_name} paid {amount} in full.
            This records one contribution. As collector, {payer.display_name} also holds any surplus.
            Rejection leaves balances unchanged.
          </p>
        ) : (
          <p>
            {statusLabels[proposal.status]} by {proposal.decided_by?.display_name}
            {decidedAt && ` on ${decidedAt}`}.
            {proposal.expense_id ? " Payment recorded at approval." : " No payment recorded."}
          </p>
        )}
        {error && <FormErrorBanner>{error}</FormErrorBanner>}
        {pending && canReview && (
          <DialogFooter className="sm:flex-wrap">
            <Button variant="ghost" disabled={!!saving} onClick={onClose}>Cancel</Button>
            <Button variant="outline" disabled={!!saving} onClick={() => void decide("REJECTED")}>
              {saving === "REJECTED" ? "Rejecting..." : "Reject proposal"}
            </Button>
            <Button disabled={!!saving} onClick={() => void decide("APPROVED")}>
              {saving === "APPROVED" ? "Approving..." : "Approve and record payment"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
