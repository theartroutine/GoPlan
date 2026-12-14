"use client";

import { Check, Loader2, Pencil } from "lucide-react";
import { useState } from "react";

import type {
  ExpenseDetailResponse,
  ExpenseParticipantContribution,
} from "@/features/trips/domain/expenses-types";
import { splitLabel } from "@/features/trips/domain/expense-split";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import {
  formatExpenseMoney,
  formatSignedAmount,
  normalizeExpenseMoneyInput,
} from "@/features/trips/domain/expenses-money";
import { setExpenseContribution } from "@/features/trips/infrastructure/expenses-api";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

type ContributionEditorProps = {
  detail: ExpenseDetailResponse;
  tripId: string;
  canManageExpenses: boolean;
  mutationLocked: boolean;
  onChanged: (expenseId: string) => void | Promise<void>;
};

export function ContributionEditor({
  detail,
  tripId,
  canManageExpenses,
  mutationLocked,
  onChanged,
}: ContributionEditorProps) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const [original, setOriginal] = useState<ExpenseParticipantContribution | null>(null);
  const [draftAmount, setDraftAmount] = useState("");
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readOnly = !canManageExpenses || detail.locked || mutationLocked;

  function startEditing(participant: ExpenseParticipantContribution) {
    setOriginal(participant);
    setDraftAmount(participant.contributed_amount);
    setError(null);
  }

  async function saveContribution(participant: ExpenseParticipantContribution) {
    const normalizedAmount = normalizeExpenseMoneyInput(draftAmount, detail.currency_code);
    if (
      normalizedAmount.value === null ||
      Number(normalizedAmount.value) < 0 ||
      Number.isNaN(Number(normalizedAmount.value))
    ) {
      setError("Enter a valid contribution amount.");
      return;
    }

    setPendingUserId(participant.user_id);
    setError(null);
    try {
      await setExpenseContribution(tripId, detail.id, participant.user_id, {
        amount: normalizedAmount.value,
      });
      setOriginal(null);
      await onChanged(detail.id);
    } catch (err) {
      checkWriteAccess(err);
      setError(
        getExpenseErrorMessage(
          err,
          `Could not save ${participant.display_name}'s contribution.`,
        ),
      );
    } finally {
      setPendingUserId(null);
    }
  }

  return (
    <div className="px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-base font-semibold">Participants ({detail.participants.length})</h3>
        <p className="text-[0.9375rem]">{splitLabel[detail.split_mode]}</p>
      </div>

      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-destructive">
          {error}
        </p>
      )}

      {/* Labels once for the whole table; every row repeats them for screen readers only. */}
      <div aria-hidden="true" className="mt-3 grid grid-cols-3 gap-x-3 text-right text-sm font-semibold">
        <span>Share</span>
        <span>Paid in</span>
        <span>Difference</span>
      </div>

      <div className="mt-1.5 divide-y divide-border border-t border-border">
        {detail.participants.map((participant) => {
          const isEditing = original?.user_id === participant.user_id;
          const changed = isEditing && original.contributed_amount !== participant.contributed_amount;
          const isPending = pendingUserId === participant.user_id;
          const holdsExtra = /[1-9]/.test(participant.surplus_held ?? "");
          const paidIn = formatExpenseMoney(participant.contributed_amount, detail.currency_code);

          return (
            <div key={participant.user_id} className="py-3 text-[0.9375rem]">
              <p className="min-w-0 wrap-anywhere">
                <span className="font-semibold">{participant.display_name}</span>
                {participant.percentage && <span className="tabular-nums"> · {participant.percentage}%</span>}
              </p>
              <div className="mt-1 grid grid-cols-3 items-center gap-x-3 text-right tabular-nums">
                <span className="wrap-anywhere">
                  <span className="sr-only">Share </span>
                  {formatExpenseMoney(participant.share_amount, detail.currency_code)}
                </span>
                {!readOnly && !isEditing ? (
                  <button
                    type="button"
                    onClick={() => startEditing(participant)}
                    aria-label={`Edit contribution for ${participant.display_name}`}
                    className="-mr-1.5 inline-flex min-h-11 items-center justify-end gap-1.5 justify-self-end rounded-md px-1.5 font-medium underline decoration-border decoration-dotted underline-offset-4 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                  >
                    <span className="wrap-anywhere">{paidIn}</span>
                    <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
                  </button>
                ) : (
                  <span className="wrap-anywhere">
                    <span className="sr-only">Paid in </span>
                    {paidIn}
                  </span>
                )}
                <span className="font-semibold wrap-anywhere">
                  <span className="sr-only">Difference </span>
                  {formatSignedAmount(participant.balance, detail.currency_code)}
                </span>
              </div>

              {holdsExtra && (
                <p className="mt-1 text-sm">
                  Holds{" "}
                  <span className="font-semibold tabular-nums">
                    {formatExpenseMoney(participant.surplus_held ?? "0", detail.currency_code)}
                  </span>{" "}
                  extra for the group
                </p>
              )}

              {changed && !isPending && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  This contribution changed. Copy your draft and cancel to review the new amount.
                </p>
              )}

              {/* Edit form */}
              {isEditing && (
                <div className="mt-2.5 flex flex-wrap items-end gap-2">
                  <div className="min-w-40 flex-1 space-y-1">
                    <Label
                      htmlFor={`contribution-${participant.user_id}`}
                      className="text-sm"
                    >
                      Amount {participant.display_name} contributed
                    </Label>
                    <Input
                      id={`contribution-${participant.user_id}`}
                      value={draftAmount}
                      onChange={(e) => setDraftAmount(e.target.value)}
                      inputMode="decimal"
                      disabled={isPending}
                      className="h-8 text-sm"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="h-8"
                    disabled={isPending || readOnly || changed}
                    onClick={() => void saveContribution(participant)}
                    aria-label={`Save contribution for ${participant.display_name}`}
                  >
                    {isPending ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Check className="size-3.5" />
                    )}
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    disabled={isPending}
                    onClick={() => setOriginal(null)}
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
