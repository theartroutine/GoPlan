"use client";

import { Loader2, Pencil, Plus } from "lucide-react";
import { FormEvent, type SetStateAction, useCallback, useState } from "react";

import type { TripMemberItem } from "@/features/trips/domain/types";
import type {
  ExpenseDetailResponse,
  ExpenseResponse,
  UpdateExpensePayload,
} from "@/features/trips/domain/expenses-types";
import { newRequestId } from "@/features/trips/domain/expense-request";
import { expenseTitleError } from "@/features/trips/domain/expense-title";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import { expenseSelection, initialSplit, previewSplit, type SplitDraft } from "@/features/trips/domain/expense-split";
import {
  expenseAmountHint,
  normalizeExpenseMoneyInput,
  readBackExpenseAmount,
} from "@/features/trips/domain/expenses-money";
import { apiBudgetToInputValue } from "@/features/trips/domain/money";
import {
  createExpense,
  updateExpense,
} from "@/features/trips/infrastructure/expenses-api";
import { ExpenseSplitEditor } from "@/features/trips/presentation/expense-split-editor";
import { ReceiptReview, ReceiptScanner } from "@/features/trips/presentation/receipt-scanner";
import { useKeptDraft, useTripDrafts } from "@/features/trips/presentation/trip-drafts";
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
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";

type ExpenseFormDialogProps = {
  tripId: string;
  currencyCode: string;
  open: boolean;
  readOnly?: boolean;
  /** The latest version is still being read, so saving waits. */
  checking?: boolean;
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
  currencyCode: initialCurrency,
  onOpenChange,
  readOnly,
  checking,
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
  // A new expense and each recorded expense edit keep separate drafts.
  const draftKey = isEditMode ? `expense-edit:${expense?.id ?? ""}` as const : "expense";
  const drafts = useTripDrafts();
  const [kept] = useState(() => isEditMode && !expense ? null : drafts.get(draftKey));
  const [currencyCode] = useState(kept?.currencyCode ?? initialCurrency);
  // One id per draft: a retry after a lost response replays the saved expense.
  const [requestId] = useState(() => kept?.requestId ?? newRequestId());
  const [scanned, setScanned] = useState(kept?.scanned ?? false);
  // Freeze the visible roster for this draft, including the default "everyone" selection.
  const [roster] = useState(kept?.roster ?? members);
  const [pristine] = useState(() => ({
    title: expense?.title ?? "",
    description: expense?.description ?? "",
    total: apiBudgetToInputValue(expense?.total_amount, currencyCode),
    collectorId: expense?.collector.id ?? roster.find((member) => member.role === "CAPTAIN")?.user.id ?? "",
    selected: expense?.participants.map((row) => row.user_id) ?? roster.map(({ user }) => user.id),
    split: initialSplit(expense),
  }));
  const [draft, setDraft] = useState(kept?.split ?? pristine.split);
  const [title, setTitle] = useState(kept?.title ?? pristine.title);
  const [description, setDescription] = useState(kept?.description ?? pristine.description);
  const [totalAmount, setTotalAmount] = useState(kept?.total ?? pristine.total);
  const [collectorId, setCollectorId] = useState(kept?.collectorId ?? pristine.collectorId);
  const [selected, setSelected] = useState(() => new Set(kept?.selected ?? pristine.selected));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const fields = { title, description, total: totalAmount, collectorId, selected: [...selected].sort(), split: draft };
  const dirty = scanned ||
    JSON.stringify(fields) !== JSON.stringify({ ...pristine, selected: [...pristine.selected].sort() });
  const finish = useKeptDraft(draftKey, dirty && !submitting && (!isEditMode || expense) ? {
    ...fields, requestId, currencyCode, roster, scanned, base: expense,
  } : null);
  const [invalidField, setInvalidField] = useState<"title" | "amount" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const split = expenseSelection(roster, expense, selected, collectorId);
  const amountReadBack = readBackExpenseAmount(totalAmount, currencyCode);
  const preview = previewSplit(totalAmount, currencyCode, split.ids, draft);
  const allSelected = split.activeIds.every((id) => selected.has(id));
  const people = [
    ...roster.map(({ user }) => ({ ...user, departed: false })),
    ...split.departed.map((row) => ({
      id: row.user_id, display_name: row.display_name, identify_tag: row.identify_tag, departed: true,
    })),
  ];

  const changeSplit = useCallback((next: SetStateAction<SplitDraft>) => {
    setDraft(next);
    setError(null);
  }, []);
  const toggleParticipant = useCallback((id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setError(null);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || submitting || split.error || preview.error) return;
    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    const normalizedAmount = normalizeExpenseMoneyInput(totalAmount, currencyCode);

    setError(null);
    if (expenseTitleError(cleanTitle)) {
      setInvalidField("title");
      document.getElementById(titleId)?.focus();
      return;
    }
    if (!normalizedAmount.value || !preview.shares.size) {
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
          expected_updated_at: expense.updated_at,
          ...(draft.mode === "EQUAL" && expense.split_mode !== "EQUAL" ? { split_mode: draft.mode } : preview.payload),
          ...(split.changed ? { participant_ids: split.ids, check_participant_order: true } : {}),
        };
        if (collectorId && collectorId !== expense.collector.id) {
          payload.collector_id = collectorId;
        }

        const updatedExpense = await updateExpense(tripId, expense.id, payload);
        finish();
        await onUpdated?.(updatedExpense);
      } else {
        const payload = {
          title: cleanTitle,
          description: cleanDescription,
          total_amount: normalizedAmount.value,
          currency_code: currencyCode,
          ...preview.payload,
          request_id: requestId,
          ...(scanned && {
            participant_membership_ids: roster.filter(({ user }) => selected.has(user.id)).map((m) => m.membership_id),
          }),
          collector_id: collectorId,
          participant_ids: split.ids, check_participant_order: true,
        };
        const createdExpense = await createExpense(tripId, payload);
        finish();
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
      <DialogHeader className="px-9 sm:pl-0">
        <DialogTitle>{dialogTitle}</DialogTitle>
        {/* Adding needs no preamble; editing warns that the saved split is kept. */}
        <DialogDescription className={isEditMode ? undefined : "sr-only"}>
          {isEditMode
            ? "Keep the saved split or choose a new group."
            : "Choose who shares the cost."}
        </DialogDescription>
      </DialogHeader>

      <form className="space-y-3" onSubmit={handleSubmit}>
        {!isEditMode && (
          <ReceiptScanner tripId={tripId} currency={currencyCode} disabled={!!readOnly || submitting} onApply={(result) => {
            setScanned(true);
            setTitle(result.title);
            setTotalAmount(result.amount);
            setInvalidField(null);
            setError(null);
            document.getElementById(titleId)?.focus();
          }} />
        )}
        {changed && !submitting && (
          <FormErrorBanner>This expense changed. Copy anything you need, then discard this draft to review the latest version.</FormErrorBanner>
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
            disabled={submitting}
            required
            aria-required="true"
          />
          {invalidField === "title" && (
            <p id={`${titleId}-error`} role="alert" className="text-sm text-destructive">
              {expenseTitleError(title.trim())}
            </p>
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
              aria-describedby={invalidField === "amount" ? `${totalAmountId}-error`
                : amountReadBack ? `${totalAmountId}-readback` : undefined}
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
          {invalidField === "amount" ? (
            <p id={`${totalAmountId}-error`} role="alert" className="text-sm text-destructive">
              Enter a valid total amount. {expenseAmountHint(currencyCode)}
            </p>
          ) : amountReadBack && (
            <p id={`${totalAmountId}-readback`} className="text-sm text-muted-foreground tabular-nums">
              {amountReadBack}
            </p>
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
        </div>

        <fieldset disabled={submitting} className="min-w-0 space-y-1">
          <legend className="text-sm font-medium">Who shares this cost</legend>
          <ExpenseSplitEditor
            draft={draft}
            onChange={changeSplit}
            currency={currencyCode} preview={preview} people={people} selected={selected}
            onToggle={toggleParticipant}
          >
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
          </ExpenseSplitEditor>
          {split.error && <p id={splitErrorId} role="alert" className="text-sm text-destructive">{split.error}</p>}
        </fieldset>

        {scanned && <ReceiptReview key={JSON.stringify([title, totalAmount, split.ids, draft, collectorId])} currency={currencyCode} direct />}
        {error && <FormErrorBanner>{error}</FormErrorBanner>}
        {isEditMode && (
          // The wait is short. The spinner in the button shows it without moving the buttons.
          <p role="status" className={checking ? "sr-only" : "text-sm empty:hidden"}>
            {!expense || !readOnly || changed || submitting ? "" : checking
              ? "Checking for changes. You can save when this finishes."
              : "This expense can’t be saved now. Close this form and check it again."}
          </p>
        )}
        <DialogFooter className="flex-row flex-wrap justify-end">
          <Button type="button" className="min-h-11" variant="outline" disabled={submitting}
            onClick={() => dirty ? setConfirmDiscard(true) : onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-11" disabled={readOnly || submitting || Boolean(split.error || preview.error)}>
            {submitting || (checking && !changed) ? (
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
      <UnsavedChangesDialog open={confirmDiscard} onCancel={() => setConfirmDiscard(false)} onDiscard={() => {
        setConfirmDiscard(false);
        finish();
        onOpenChange(false);
      }} />
    </>
  );
}
