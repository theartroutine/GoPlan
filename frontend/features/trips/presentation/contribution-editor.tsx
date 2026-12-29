"use client";

import { Check, Loader2, Pencil } from "lucide-react";
import { useState } from "react";

import type {
  ExpenseDetailResponse,
  ExpenseParticipantContribution,
} from "@/features/trips/domain/expenses-types";
import { splitLabel } from "@/features/trips/domain/expense-split";
import {
  getExpenseErrorCode,
  getExpenseErrorMessage,
  getExpenseErrorStatus,
} from "@/features/trips/domain/expenses-errors";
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
import { cn } from "@/shared/lib/utils";

type ContributionEditorProps = {
  detail: ExpenseDetailResponse;
  tripId: string;
  canManageExpenses: boolean;
  mutationLocked: boolean;
  onChanged: (expenseId: string) => void | Promise<void>;
};

/** Each name sits on its own line above three amount columns; the editable one is wider for its pencil. */
const PARTICIPANT_COLUMNS = "grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)] gap-x-2";

export function ContributionEditor(props: ContributionEditorProps) {
  return <ExpenseContributions key={`${props.tripId}:${props.detail.id}`} {...props} />;
}

// Keep one draft across temporary row removals without rendering the list on each keystroke.
function createEdit(original: ExpenseParticipantContribution) {
  let amount = original.contributed_amount;
  return {
    original,
    readAmount: () => amount,
    rememberAmount: (value: string) => {
      amount = value;
    },
  };
}

function ExpenseContributions({
  detail,
  tripId,
  canManageExpenses,
  mutationLocked,
  onChanged,
}: ContributionEditorProps) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const [edit, setEdit] = useState<ReturnType<typeof createEdit> | null>(null);
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A 409 means another session saved first; the captain reloads before saving again.
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  const readOnly = !canManageExpenses || detail.locked || mutationLocked;

  function startEditing(participant: ExpenseParticipantContribution) {
    setEdit(createEdit(participant));
    setError(null);
    setStale(false);
  }

  async function reloadExpense() {
    setReloading(true);
    try {
      await onChanged(detail.id);
      setError(null);
      setStale(false);
    } catch {
      // Defensive: if a reload ever throws, keep the prompt so the captain can retry.
    } finally {
      setReloading(false);
    }
  }

  async function saveContribution(participant: ExpenseParticipantContribution, draftAmount: string) {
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
    setStale(false);
    try {
      await setExpenseContribution(tripId, detail.id, participant.user_id, {
        amount: normalizedAmount.value,
        expected_updated_at: detail.updated_at,
      });
      setEdit((current) => (current === edit ? null : current));
      await onChanged(detail.id);
    } catch (err) {
      checkWriteAccess(err);
      if (getExpenseErrorStatus(err) === 409 && getExpenseErrorCode(err) === "PARTICIPANT_CONFLICT") {
        setStale(true);
        setError("Someone else changed this expense. Reload to see the latest amounts, then save again.");
        return;
      }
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

  // Names are not unique; when two people share one, their tags tell them apart.
  const nameCounts = new Map<string, number>();
  for (const { display_name } of detail.participants) {
    nameCounts.set(display_name, (nameCounts.get(display_name) ?? 0) + 1);
  }
  const labelFor = (participant: ExpenseParticipantContribution) =>
    participant.identify_tag && (nameCounts.get(participant.display_name) ?? 0) > 1
      ? `${participant.display_name} ${participant.identify_tag}`
      : participant.display_name;

  return (
    <div className="px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-[1.0625rem] font-semibold">Participants ({detail.participants.length})</h3>
        <p className="text-[0.9375rem]">{splitLabel[detail.split_mode]}</p>
      </div>

      {error && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
          {stale && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-8"
              disabled={reloading}
              onClick={() => void reloadExpense()}
            >
              {reloading && <Loader2 className="size-3.5 animate-spin" />}
              Reload
            </Button>
          )}
        </div>
      )}

      {/* Labels once for the whole table, kept light above a firm rule; rows repeat them for screen readers. */}
      <div
        aria-hidden="true"
        className={cn(
          "mt-3 grid border-b-[1.5px] border-foreground pb-2 text-right text-[0.8125rem] font-medium text-foreground/75",
          PARTICIPANT_COLUMNS,
        )}
      >
        <span>Share</span>
        <span>Paid in</span>
        <span>Difference</span>
      </div>

      <div className="divide-y divide-border">
        {detail.participants.map((participant) => {
          const isEditing = edit?.original.user_id === participant.user_id;
          const changed = isEditing && edit.original.contributed_amount !== participant.contributed_amount;
          const isPending = pendingUserId === participant.user_id;
          const holdsExtra = /[1-9]/.test(participant.surplus_held ?? "");
          const paidIn = formatExpenseMoney(participant.contributed_amount, detail.currency_code);
          const label = labelFor(participant);
          const paidInId = `contribution-paid-${participant.user_id}`;

          return (
            <div key={participant.user_id} className="py-3 text-[0.9375rem]">
              <div className={cn("grid items-center gap-y-1 text-right tabular-nums", PARTICIPANT_COLUMNS)}>
                <p className="col-span-3 min-w-0 text-left wrap-anywhere">
                  <span className="font-medium">{participant.display_name}</span>
                  {label !== participant.display_name && <span> {participant.identify_tag}</span>}
                  {participant.percentage && <span> · {participant.percentage}%</span>}
                </p>
                <span className="wrap-anywhere">
                  <span className="sr-only">Share </span>
                  {formatExpenseMoney(participant.share_amount, detail.currency_code)}
                </span>
                {!readOnly && !isEditing ? (
                  <button
                    type="button"
                    onClick={() => startEditing(participant)}
                    aria-label={`Edit contribution for ${label}`}
                    aria-describedby={paidInId}
                    className="-mr-1.5 inline-flex min-h-11 items-center justify-end gap-1 justify-self-end rounded-md px-1.5 underline decoration-border decoration-dotted underline-offset-4 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                  >
                    <span id={paidInId} className="wrap-anywhere">
                      <span className="sr-only">Paid in </span>
                      {paidIn}
                    </span>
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

              {isEditing && (
                <ContributionForm
                  edit={edit}
                  label={label}
                  isPending={isPending}
                  saveBlocked={readOnly || changed || stale}
                  onSave={(amount) => void saveContribution(participant, amount)}
                  onCancel={() => setEdit(null)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

type ContributionFormProps = {
  edit: ReturnType<typeof createEdit>;
  label: string;
  isPending: boolean;
  saveBlocked: boolean;
  onSave: (amount: string) => void;
  onCancel: () => void;
};

function ContributionForm({
  edit,
  label,
  isPending,
  saveBlocked,
  onSave,
  onCancel,
}: ContributionFormProps) {
  const { original } = edit;
  const [draftAmount, setDraftAmount] = useState(edit.readAmount);

  return (
    <div className="mt-2.5 flex flex-wrap items-end gap-2">
      <div className="min-w-40 flex-1 space-y-1">
        <Label htmlFor={`contribution-${original.user_id}`} className="text-sm">
          Amount {label} contributed
        </Label>
        {/* Contain layout only on the explicitly sized field. Block display avoids a baseline gap. */}
        <Input
          id={`contribution-${original.user_id}`}
          value={draftAmount}
          onChange={(e) => {
            edit.rememberAmount(e.target.value);
            setDraftAmount(e.target.value);
          }}
          inputMode="decimal"
          disabled={isPending}
          className="block h-8 text-sm [contain:size_layout]"
        />
      </div>
      <Button
        type="button"
        size="sm"
        className="h-8"
        disabled={isPending || saveBlocked}
        onClick={() => onSave(draftAmount)}
        aria-label={`Save contribution for ${label}`}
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
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}
