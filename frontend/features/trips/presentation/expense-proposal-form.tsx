"use client";

import { type FormEvent, useState } from "react";

import type { ExpenseProposal } from "@/features/trips/domain/expense-proposals";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { normalizeExpenseMoneyInput } from "@/features/trips/domain/expenses-money";
import type { TripMemberItem } from "@/features/trips/domain/types";
import { submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || readOnly || splitChanged) return;
    const form = new FormData(event.currentTarget);
    const title = String(form.get("title")).trim();
    const amount = normalizeExpenseMoneyInput(String(form.get("amount")), currencyCode);
    if (!title) {
      setError("Enter an expense name.");
      document.getElementById("proposal-title")?.focus();
      return;
    }
    if (!amount.value || Number(amount.value) <= 0) {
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
        participant_ids: participants.map(({ user }) => user.id),
      }));
    } catch (err) {
      checkAccess(err, "role");
      setError(getExpenseErrorMessage(err, "Could not send your proposal. Try again."));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Propose an expense</DialogTitle>
          <DialogDescription>
            Enter the full amount you paid. The captain must approve it before it counts toward balances.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <fieldset className="min-w-0 space-y-4" disabled={saving}>
            <div className="space-y-2">
              <Label htmlFor="proposal-title">Expense name</Label>
              <Input id="proposal-title" name="title" maxLength={120} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-amount">Amount you paid ({currencyCode})</Label>
              <Input id="proposal-amount" name="amount" inputMode="decimal" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="proposal-notes">Notes (optional)</Label>
              <Textarea id="proposal-notes" name="notes" maxLength={2000} />
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Split equally ({participants.length} selected)</legend>
              <div className="max-h-52 divide-y overflow-y-auto rounded-lg border px-3">
                {members.map(({ user, membership_id }) => (
                  <label key={membership_id} className="flex min-h-11 items-center gap-3 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      checked={selected.includes(membership_id)}
                      disabled={user.id === userId}
                      onChange={(event) => setSelected(event.target.checked
                        ? [...selected, membership_id] : selected.filter((id) => id !== membership_id))}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {user.display_name}{user.id === userId && " (you, payer)"}
                      <span className="block text-xs text-muted-foreground">{user.identify_tag}</span>
                    </span>
                  </label>
                ))}
              </div>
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={readOnly || splitChanged}>{saving ? "Sending..." : "Send proposal"}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
