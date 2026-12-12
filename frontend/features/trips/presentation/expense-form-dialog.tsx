"use client";

import { Loader2, Pencil, Plus } from "lucide-react";
import { FormEvent, useState } from "react";

import type { TripMemberItem } from "@/features/trips/domain/types";
import type {
  ExpenseDetailResponse,
  ExpenseResponse,
  UpdateExpensePayload,
} from "@/features/trips/domain/expenses-types";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { expenseSelection, previewShares } from "@/features/trips/domain/expense-split";
import { formatExpenseMoney, normalizeExpenseMoneyInput } from "@/features/trips/domain/expenses-money";
import { apiBudgetToInputValue } from "@/features/trips/domain/money";
import {
  createExpense,
  updateExpense,
} from "@/features/trips/infrastructure/expenses-api";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";

type ExpenseFormDialogProps = {
  tripId: string;
  currencyCode: string;
  open: boolean;
  readOnly?: boolean;
  changed?: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "create" | "edit";
  expense?: ExpenseDetailResponse | null;
  members: TripMemberItem[];
  onCreated?: (expense: ExpenseResponse) => void | Promise<void>;
  onUpdated?: (expense: ExpenseDetailResponse) => void | Promise<void>;
};

export function ExpenseFormDialog(props: ExpenseFormDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  return (
    <Dialog open={props.open} onOpenChange={(open) => {
      if (!submitting) props.onOpenChange(open);
    }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:px-6">
        <ExpenseForm {...props} submitting={submitting} setSubmitting={setSubmitting} />
      </DialogContent>
    </Dialog>
  );
}

function ExpenseForm({
  tripId,
  currencyCode,
  onOpenChange,
  readOnly,
  changed,
  mode = "create",
  expense = null,
  members,
  onCreated,
  onUpdated,
  submitting,
  setSubmitting,
}: ExpenseFormDialogProps & { submitting: boolean; setSubmitting: (value: boolean) => void }) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const isEditMode = mode === "edit";
  const [title, setTitle] = useState(expense?.title ?? "");
  const [description, setDescription] = useState(expense?.description ?? "");
  const [totalAmount, setTotalAmount] = useState(() =>
    apiBudgetToInputValue(expense?.total_amount, currencyCode),
  );
  // Freeze the visible roster for this draft, including the default "everyone" selection.
  const [roster] = useState(members);
  const [collectorId, setCollectorId] = useState(
    expense?.collector.id ?? roster.find((member) => member.role === "CAPTAIN")?.user.id ?? "",
  );
  const [selected, setSelected] = useState(() => new Set(
    expense?.participants.map((row) => row.user_id) ?? roster.map(({ user }) => user.id),
  ));
  const [invalidField, setInvalidField] = useState<"title" | "amount" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const split = expenseSelection(roster, expense, selected, collectorId);
  const shares = previewShares(totalAmount, currencyCode, split.ids);
  const allSelected = split.activeIds.every((id) => selected.has(id));
  const people = [
    ...roster.map(({ user }) => ({ ...user, departed: false })),
    ...split.departed.map((row) => ({
      id: row.user_id, display_name: row.display_name, identify_tag: row.identify_tag, departed: true,
    })),
  ];

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || submitting || split.error) return;
    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    const normalizedAmount = normalizeExpenseMoneyInput(totalAmount, currencyCode);

    setError(null);
    if (!cleanTitle) {
      setInvalidField("title");
      document.getElementById(titleId)?.focus();
      return;
    }
    if (!normalizedAmount.value || !shares.size) {
      setInvalidField("amount");
      document.getElementById(totalAmountId)?.focus();
      return;
    }

    setSubmitting(true);
    setInvalidField(null);
    try {
      if (isEditMode) {
        if (!expense) {
          setError("Could not find the expense to update.");
          return;
        }

        const payload: UpdateExpensePayload = {
          title: cleanTitle,
          description: cleanDescription,
          total_amount: normalizedAmount.value,
          expected_participant_ids: split.original,
          ...(split.changed ? { participant_ids: split.ids } : {}),
        };
        if (collectorId && collectorId !== expense.collector.id) {
          payload.collector_id = collectorId;
        }

        const updatedExpense = await updateExpense(tripId, expense.id, payload);
        await onUpdated?.(updatedExpense);
      } else {
        const payload = {
          title: cleanTitle,
          description: cleanDescription,
          total_amount: normalizedAmount.value,
          collector_id: collectorId,
          participant_ids: split.ids,
        };
        const createdExpense = await createExpense(tripId, payload);
        await onCreated?.(createdExpense);
      }

      onOpenChange(false);
    } catch (err) {
      checkWriteAccess(err);
      setError(
        getExpenseErrorMessage(
          err,
          isEditMode
            ? "Could not save the expense. Check the data and try again."
            : "Could not create the expense. Check the data and try again.",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const titleId = isEditMode ? "edit-expense-title" : "expense-title";
  const descriptionId = isEditMode ? "edit-expense-description" : "expense-description";
  const totalAmountId = isEditMode ? "edit-expense-total-amount" : "expense-total-amount";
  const collectorIdField = isEditMode ? "edit-expense-collector" : "expense-collector";
  const dialogTitle = isEditMode ? "Edit expense" : "Add expense";
  const submitLabel = isEditMode ? "Save expense" : "Create expense";
  const splitErrorId = collectorIdField + "-split-error";

  return (
    <>
      <DialogHeader>
        <DialogTitle>{dialogTitle}</DialogTitle>
        <DialogDescription>
          {isEditMode
            ? "Keep the saved split or choose a new group."
            : "Choose who shares the cost."}
        </DialogDescription>
      </DialogHeader>

      <form className="space-y-3" onSubmit={handleSubmit}>
        {changed && !submitting && (
          <FormErrorBanner>This expense changed. Copy your draft and reopen the expense to review it.</FormErrorBanner>
        )}
        <div className="space-y-2">
          <Label htmlFor={titleId}>Expense name</Label>
          <Input
            id={titleId}
            value={title}
            aria-invalid={invalidField === "title"}
            aria-describedby={invalidField === "title" ? `${titleId}-error` : undefined}
            onChange={(event) => {
              setTitle(event.target.value);
              if (invalidField === "title") setInvalidField(null);
            }}
            maxLength={120}
            disabled={submitting}
            required
            aria-required="true"
          />
          {invalidField === "title" && (
            <p id={`${titleId}-error`} role="alert" className="text-sm text-destructive">Enter an expense name.</p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor={descriptionId}>Description</Label>
          <Textarea
            className="min-h-12"
            id={descriptionId}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={totalAmountId}>Total amount</Label>
          <div className="flex items-center gap-2">
            <Input
              id={totalAmountId}
              value={totalAmount}
              aria-invalid={invalidField === "amount"}
              aria-describedby={invalidField === "amount" ? `${totalAmountId}-error` : undefined}
              onChange={(event) => {
                setTotalAmount(event.target.value);
                if (invalidField === "amount") setInvalidField(null);
              }}
              inputMode="decimal"
              disabled={submitting}
              required
              aria-required="true"
            />
            <span className="shrink-0 rounded-md border border-border bg-muted px-2.5 py-2 text-xs font-medium text-muted-foreground">
              {currencyCode}
            </span>
          </div>
          {invalidField === "amount" && (
            <p id={`${totalAmountId}-error`} role="alert" className="text-sm text-destructive">Enter a valid total amount.</p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor={collectorIdField}>Collector</Label>
          <select
            id={collectorIdField}
            value={collectorId}
            onChange={(event) => {
              setCollectorId(event.target.value);
              setError(null);
            }}
            disabled={submitting}
            aria-describedby={split.error ? splitErrorId : undefined}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-base shadow-xs focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
          >
            {people.filter((person) => !person.departed || person.id === expense?.collector.id).map((person) => (
              <option key={person.id} value={person.id}>
                {person.display_name} {person.identify_tag}{person.departed ? " (left trip)" : ""}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">Choosing a collector does not record a payment.</p>
        </div>

        <fieldset disabled={submitting} className="min-w-0 space-y-1">
          <legend className="text-sm font-medium">Split equally</legend>
          <div className="flex items-center justify-between gap-2">
            <span role="status" className="text-sm text-muted-foreground">
              {selected.size} of {people.length} selected
            </span>
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => {
              setSelected(new Set(allSelected ? [] : [...selected, ...split.activeIds]));
              setError(null);
            }}>
              {allSelected ? "Clear all" : split.departed.length ? "Add all active" : "Select all"}
            </Button>
          </div>
          <div className="max-h-52 divide-y overflow-y-auto rounded-md border">
            {people.map((person) => {
              const share = shares.get(person.id);
              return (
                <label key={person.id} className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50 focus-within:bg-muted">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    checked={selected.has(person.id)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(person.id);
                      else next.delete(person.id);
                      setSelected(next);
                      setError(null);
                    }}
                  />
                  <span className="min-w-0 flex-1 break-words">
                    {person.display_name}{person.departed && " (left trip)"}
                    <span className="block text-xs text-muted-foreground">{person.identify_tag}</span>
                  </span>
                  {share && (
                    <span className="max-w-1/2 break-words text-right font-medium tabular-nums">
                      {formatExpenseMoney(share, currencyCode)}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          {split.error && <p id={splitErrorId} role="alert" className="text-sm text-destructive">{split.error}</p>}
        </fieldset>

        {error && <FormErrorBanner>{error}</FormErrorBanner>}
        <DialogFooter className="flex-row flex-wrap justify-end">
          <Button type="button" className="min-h-11" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-11" disabled={readOnly || submitting || Boolean(split.error)}>
            {submitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : isEditMode ? (
              <Pencil className="size-4" />
            ) : (
              <Plus className="size-4" />
            )}
            {submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
