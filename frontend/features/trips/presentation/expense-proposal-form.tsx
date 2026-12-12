"use client";

import { type FormEvent, useState } from "react";

import type { ExpenseProposal } from "@/features/trips/domain/expense-proposals";
import { expenseTitleError } from "@/features/trips/domain/expense-title";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { initialSplit, previewSplit, splitLabel } from "@/features/trips/domain/expense-split";
import { normalizeExpenseMoneyInput } from "@/features/trips/domain/expenses-money";
import type { TripMemberItem } from "@/features/trips/domain/types";
import { submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
import { ExpenseSplitEditor } from "@/features/trips/presentation/expense-split-editor";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";

type Props = {
  tripId: string;
  userId: string;
  readOnly?: boolean;
  members: TripMemberItem[];
  currencyCode: string;
  onClose: () => void;
  onSent: (proposal: ExpenseProposal) => void;
};

function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Local HTTP can still generate random bytes. DRF accepts compact UUID hex.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function ExpenseProposalForm({ tripId, userId, members, currencyCode: initialCurrency, readOnly, onClose, onSent }: Props) {
  const checkAccess = useTripWriteAccessCheck();
  // Keep the amount in the unit the payer saw. The server rejects stale currency.
  const [currencyCode] = useState(initialCurrency);
  const [requestId] = useState(newRequestId);
  // A roster refresh can remove a participant or replace a membership after rejoining.
  const [selected, setSelected] = useState(() => members.map((member) => member.membership_id));
  const participants = members.filter((member) => selected.includes(member.membership_id));
  const splitChanged = participants.length !== selected.length;
  const ids = participants.map(({ user }) => user.id);
  const [total, setTotal] = useState("");
  const [draft, setDraft] = useState(() => initialSplit());
  const preview = previewSplit(total, currencyCode, ids, draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || readOnly || splitChanged || preview.error) return;
    const form = new FormData(event.currentTarget);
    const title = String(form.get("title")).trim();
    const amount = normalizeExpenseMoneyInput(total, currencyCode);
    const nameError = expenseTitleError(title);
    if (nameError) {
      setError(nameError);
      document.getElementById("proposal-title")?.focus();
      return;
    }
    if (!amount.value || !preview.shares.size) {
      setError(`Enter a valid amount greater than zero in ${currencyCode}.`);
      document.getElementById("proposal-amount")?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSent(await submitProposal(tripId, {
        request_id: requestId, title, total_amount: amount.value, currency_code: currencyCode,
        description: String(form.get("notes")).trim(),
        participant_ids: ids, check_participant_order: true, ...preview.payload,
      }));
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
            <div className="space-y-2">
              <Label htmlFor="proposal-title">Expense name</Label>
              <Input id="proposal-title" name="title" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-amount">Amount you paid ({currencyCode})</Label>
              <Input id="proposal-amount" name="amount" inputMode="decimal" value={total} onChange={(event) => setTotal(event.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-notes">Notes (optional)</Label>
              <Textarea id="proposal-notes" name="notes" maxLength={2000} />
            </div>
            <fieldset className="min-w-0 space-y-2">
              <legend className="sr-only">Split method and participants</legend>
              <ExpenseSplitEditor
                draft={draft} onChange={(next) => { setDraft(next); setError(null); }}
                currency={currencyCode} preview={preview} people={members.map(({ user }) => user)}
                selected={new Set(ids)} payerId={userId}
                onToggle={(id, checked) => {
                  const member = members.find(({ user }) => user.id === id);
                  if (!member) return;
                  setSelected(checked ? [...selected, member.membership_id]
                    : selected.filter((key) => key !== member.membership_id));
                }}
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
                  setSelected(members.filter((m) => m.user.id === userId || selected.includes(m.membership_id))
                    .map((m) => m.membership_id));
                  setError(null);
                }}>
                  Use updated split
                </Button>
              </div>
            )}
            {error && <FormErrorBanner>{error}</FormErrorBanner>}
            <DialogFooter className="flex-row flex-wrap justify-end">
              <Button type="button" className="min-h-11" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" className="min-h-11" disabled={readOnly || splitChanged || !!preview.error}>{saving ? "Sending..." : "Send proposal"}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
