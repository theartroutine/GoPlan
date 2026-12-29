"use client";

import { type FormEvent, type SetStateAction, useCallback, useState } from "react";

import type { ExpenseProposal } from "@/features/trips/domain/expense-proposals";
import { newRequestId } from "@/features/trips/domain/expense-request";
import { expenseTitleError } from "@/features/trips/domain/expense-title";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { initialSplit, previewSplit, type SplitDraft, splitLabel } from "@/features/trips/domain/expense-split";
import {
  expenseAmountHint,
  normalizeExpenseMoneyInput,
  readBackExpenseAmount,
} from "@/features/trips/domain/expenses-money";
import type { TripMemberItem } from "@/features/trips/domain/types";
import { submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
import { ExpenseSplitEditor } from "@/features/trips/presentation/expense-split-editor";
import { ReceiptReview, ReceiptScanner } from "@/features/trips/presentation/receipt-scanner";
import { useKeptDraft, useTripDrafts } from "@/features/trips/presentation/trip-drafts";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";

type Props = {
  tripId: string;
  userId: string;
  readOnly?: boolean;
  members: TripMemberItem[];
  currencyCode: string;
  // Closing keeps a started proposal for later. Cancel asks before dropping it.
  onClose: () => void;
  onSent: (proposal: ExpenseProposal) => void;
};

export function ExpenseProposalForm({
  tripId, userId, members, currencyCode: initialCurrency, readOnly, onClose, onSent,
}: Props) {
  const checkAccess = useTripWriteAccessCheck();
  const drafts = useTripDrafts();
  const [kept] = useState(() => drafts.get("proposal"));
  // Keep the amount in the unit the payer saw. The server rejects stale currency.
  const [currencyCode] = useState(kept?.currencyCode ?? initialCurrency);
  // The request ID stays with the draft so a retry replays a sent proposal.
  const [requestId] = useState(() => kept?.requestId ?? newRequestId());
  // A roster refresh can remove a participant or replace a membership after rejoining.
  const [everyone] = useState(() => members.map((member) => member.membership_id));
  const [selected, setSelected] = useState(() => kept?.selected ?? everyone);
  const selectedMemberships = new Set(selected);
  const participants = members.filter((member) => selectedMemberships.has(member.membership_id));
  const splitChanged = participants.length !== selected.length;
  const ids = participants.map(({ user }) => user.id);
  const [scanned, setScanned] = useState(kept?.scanned ?? false);
  const [title, setTitle] = useState(kept?.title ?? "");
  const [total, setTotal] = useState(kept?.total ?? "");
  const [notes, setNotes] = useState(kept?.notes ?? "");
  const [draft, setDraft] = useState(() => kept?.split ?? initialSplit());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = scanned || !!(title.trim() || total.trim() || notes.trim()) ||
    JSON.stringify([[...selected].sort(), draft]) !== JSON.stringify([[...everyone].sort(), initialSplit()]);
  const preview = previewSplit(total, currencyCode, ids, draft);
  const [saving, setSaving] = useState(false);
  const finish = useKeptDraft("proposal", dirty && !saving ? {
    requestId, currencyCode, title, total, notes, selected, split: draft, scanned,
  } : null);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: "title" | "amount"; message: string } | null>(null);
  const amountReadBack = readBackExpenseAmount(total, currencyCode);

  const changeSplit = useCallback((next: SetStateAction<SplitDraft>) => {
    setDraft(next);
    setError(null);
  }, []);
  const toggleParticipant = useCallback((id: string, checked: boolean) => {
    const member = members.find(({ user }) => user.id === id);
    if (!member) return;
    setSelected((current) => checked ? [...current, member.membership_id]
      : current.filter((key) => key !== member.membership_id));
  }, [members]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || readOnly || splitChanged || preview.error) return;
    const cleanTitle = title.trim();
    const amount = normalizeExpenseMoneyInput(total, currencyCode);
    const nameError = expenseTitleError(cleanTitle);
    setError(null);
    if (nameError) {
      setFieldError({ field: "title", message: nameError });
      document.getElementById("proposal-title")?.focus();
      return;
    }
    if (!amount.value || !preview.shares.size) {
      setFieldError({ field: "amount", message: `Enter an amount greater than zero. ${expenseAmountHint(currencyCode)}` });
      document.getElementById("proposal-amount")?.focus();
      return;
    }
    setFieldError(null);
    setSaving(true);
    try {
      const proposal = await submitProposal(tripId, {
        request_id: requestId, title: cleanTitle, total_amount: amount.value, currency_code: currencyCode,
        description: notes.trim(),
        ...(scanned && { participant_membership_ids: participants.map((member) => member.membership_id) }),
        participant_ids: ids, check_participant_order: true, ...preview.payload,
      });
      finish();
      onSent(proposal);
    } catch (err) {
      checkAccess(err, "role");
      setError(getExpenseErrorMessage(err, "Could not send your proposal. Try again."));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent showCloseButton={!saving} className="grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:px-6">
        <DialogHeader>
          <DialogTitle>Propose an expense</DialogTitle>
          <DialogDescription>
            Enter the full amount you paid. The captain must approve it before it counts toward balances.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <fieldset className="min-w-0 space-y-3" disabled={saving}>
            <ReceiptScanner tripId={tripId} currency={currencyCode} disabled={!!readOnly || saving} onApply={(result) => {
              setScanned(true);
              setTitle(result.title);
              setTotal(result.amount);
              setError(null);
              setFieldError(null);
              document.getElementById("proposal-title")?.focus();
            }} />
            <div className="space-y-2">
              <Label htmlFor="proposal-title">Expense name</Label>
              <Input
                id="proposal-title" name="title" value={title} required
                aria-invalid={fieldError?.field === "title"}
                aria-describedby={fieldError?.field === "title" ? "proposal-title-error" : undefined}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (fieldError?.field === "title") setFieldError(null);
                }}
              />
              {fieldError?.field === "title" && (
                <p id="proposal-title-error" role="alert" className="text-sm text-destructive">{fieldError.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-amount">Amount you paid ({currencyCode})</Label>
              <Input
                id="proposal-amount" name="amount" inputMode="decimal" value={total} required
                aria-invalid={fieldError?.field === "amount"}
                aria-describedby={fieldError?.field === "amount" ? "proposal-amount-error"
                  : amountReadBack ? "proposal-amount-readback" : undefined}
                onChange={(event) => {
                  setTotal(event.target.value);
                  if (fieldError?.field === "amount") setFieldError(null);
                }}
              />
              {fieldError?.field === "amount" ? (
                <p id="proposal-amount-error" role="alert" className="text-sm text-destructive">{fieldError.message}</p>
              ) : amountReadBack && (
                <p id="proposal-amount-readback" className="text-sm text-muted-foreground tabular-nums">{amountReadBack}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-notes">Notes (optional)</Label>
              <Textarea id="proposal-notes" name="notes" maxLength={2000} value={notes}
                onChange={(event) => setNotes(event.target.value)} />
            </div>
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">Who shares this cost</legend>
              <ExpenseSplitEditor
                draft={draft} onChange={changeSplit}
                currency={currencyCode} preview={preview} people={members.map(({ user }) => user)}
                selected={new Set(ids)} payerId={userId}
                onToggle={toggleParticipant}
              >
                <p className="text-sm font-medium">
                  {draft.mode === "EQUAL" ? "Split equally" : splitLabel[draft.mode]} ({participants.length} selected)
                </p>
              </ExpenseSplitEditor>
            </fieldset>
            {splitChanged && (
              <div role="alert" className="space-y-2 text-sm">
                <p>A selected member left. Review who is sharing this expense before sending.</p>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => {
                  setSelected(members.filter((m) => m.user.id === userId || selectedMemberships.has(m.membership_id))
                    .map((m) => m.membership_id));
                  setError(null);
                }}>
                  Use updated split
                </Button>
              </div>
            )}
            {scanned && <ReceiptReview key={JSON.stringify([title, total, selected, ids, draft])} currency={currencyCode} />}
            {error && <FormErrorBanner>{error}</FormErrorBanner>}
            <DialogFooter className="flex-row flex-wrap justify-end">
              <Button type="button" className="min-h-11" variant="outline"
                onClick={() => dirty ? setConfirmDiscard(true) : onClose()}>Cancel</Button>
              <Button type="submit" className="min-h-11" disabled={readOnly || splitChanged || !!preview.error}>{saving ? "Sending..." : "Send proposal"}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
      <UnsavedChangesDialog open={confirmDiscard} onCancel={() => setConfirmDiscard(false)} onDiscard={() => {
        setConfirmDiscard(false);
        finish();
        onClose();
      }} />
    </Dialog>
  );
}
