import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import type { TripDetailResponse } from "@/features/trips/domain/types";
import { formatTripMoneyAmount } from "@/features/trips/domain/money";

export const actionNames: Record<string, string> = {
  "timeline.activity.create": "Add activity",
  "timeline.activity.update": "Update activity",
  "timeline.activity.delete": "Delete activity",
  "timeline.activity.status.update": "Change activity status",
  "expense.create": "Add expense",
  "expense.update": "Update expense",
  "expense.delete": "Delete expense",
  "expense.contribution.set": "Update contributions",
  "settlement.finalize": "Finalize settlement",
  "settlement.reopen": "Reopen settlement",
  "settlement.transfer.mark_sent": "Mark transfer as sent",
  "settlement.transfer.confirm_received": "Confirm receipt",
};

const approval: Record<AIActionDraft["required_confirmation"], string> = {
  CAPTAIN: "Only the trip captain can confirm.",
  TIMELINE_ACTIVITY_STATUS: "A member with permission to change this activity’s status must confirm.",
  TRANSFER_PAYER: "Only the payer can confirm sending this transfer.",
  TRANSFER_RECIPIENT: "Only the recipient can confirm receiving this transfer.",
};

const failures: Record<string, string> = {
  AI_DRAFT_STALE: "The record changed. Ask GoPlanAI for a new draft.",
  EXPENSE_LOCKED: "This expense is locked. Review its settlement in Expenses.",
  PARTICIPANT_CONFLICT: "Check the participants and split in Expenses before requesting a new draft.",
  CONTRIBUTION_USER_NOT_PARTICIPANT: "Choose someone included in this expense.",
  COLLECTOR_NOT_PARTICIPANT: "Choose a collector included in this expense.",
  SETTLEMENT_UNDERFUNDED: "Complete the missing contributions in Expenses first.",
  SETTLEMENT_TRANSFER_TOO_LARGE: "One payment would be too large. Split the largest expenses between more people in Expenses.",
  SETTLEMENT_TRANSFER_ACTIVITY: "Recorded transfers prevent reopening this settlement.",
};

export function reviewHint(draft: AIActionDraft) {
  switch (draft.status) {
    case "CONFIRMED":
    case "EXECUTED":
      return "Changes applied.";
    case "CANCELLED":
      return "Draft cancelled. No changes applied.";
    case "EXPIRED":
      return "Draft expired.";
    case "FAILED":
      if (draft.action_type === "expense.create" && draft.error_code === "AI_DRAFT_STALE") {
        return "Check who is on the trip and ask GoPlanAI for a new expense draft.";
      }
      return failures[draft.error_code] ?? "Could not apply this draft. Check the trip and request a new draft.";
    case "NEEDS_INFO":
      return draft.can_edit
        ? "Save the missing details first. Confirmation is separate."
        : "Waiting for details: " + draft.missing_fields.map((field) => field.label).join(", ");
    case "READY":
      if (!draft.can_confirm) return approval[draft.required_confirmation];
      if (draft.action_type === "settlement.transfer.mark_sent") return "Confirm only if you already sent this payment.";
      if (draft.action_type === "settlement.transfer.confirm_received") return "Confirm only if you received this payment.";
      if (draft.action_type === "settlement.finalize") return "Confirm to lock expenses and calculate transfers.";
      if (draft.action_type === "settlement.reopen") return "Confirm to reopen expenses for editing.";
      return draft.action_type.endsWith(".delete")
        ? "Confirm to delete this record from the trip."
        : "Confirm to apply this draft to the trip.";
  }
}

export function isOpen(draft: AIActionDraft) {
  return draft.status === "READY" || draft.status === "NEEDS_INFO";
}

// Chat already orders messages by change_sequence. REST replies have only
// Django's updated_at, which can differ by less than one millisecond.
export function newerDraft(current: AIActionDraft, incoming: AIActionDraft) {
  if (current.id !== incoming.id) return current;
  if (!isOpen(current) && isOpen(incoming)) return current;
  if (current.status === "READY" && incoming.status === "NEEDS_INFO") return current;
  const delta = Date.parse(incoming.updated_at) - Date.parse(current.updated_at);
  if (delta < 0 || (delta === 0 && incoming.updated_at < current.updated_at)) return current;
  return incoming;
}

export function expenseRows(draft: AIActionDraft, trip: TripDetailResponse | null) {
  const rows = [...(draft.display.meta ?? [])];
  const { target_title: previous, collector_id: collector } = draft.preview;
  if (typeof previous === "string" && previous !== draft.display.title) {
    rows.unshift({ label: "Previous title", value: previous });
  }
  // Already saved drafts keep the display that existed when they were created.
  if (draft.action_type === "expense.update" && draft.preview.description === "" &&
      !rows.some((row) => row.label === "Description")) {
    rows.push({ label: "Description", value: "Cleared" });
  }
  function memberName(id: unknown) {
    const member = trip?.members?.find((m) => m.user.id === id || m.membership_id === id);
    return member?.user.display_name || member?.user.identify_tag || "Unknown member";
  }
  if (draft.action_type === "expense.contribution.set") {
    const currency = trip?.trip.currency_code;
    if (currency) {
      for (const entry of contributionRows(draft.preview)) {
        const amount = entry.amount ?? entry.paid_amount ?? entry.contribution_amount;
        if (typeof amount !== "string" && typeof amount !== "number") continue;
        const value = formatTripMoneyAmount(amount, currency);
        const member = entry.user_id ?? entry.target_user_id ?? entry.member_id ?? entry.payer_id ?? entry.collector_id;
        if (value) rows.push({ label: memberName(member), value: value + " " + currency });
      }
    }
  } else if (collector && !rows.some((row) => row.label === "Collector")) {
    rows.push({ label: "Collector", value: memberName(collector) });
  } else if (!collector && draft.action_type === "expense.create") {
    rows.push({ label: "Collector", value: "Confirming captain" });
  }
  return rows;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contributionRows(preview: AIActionDraft["preview"]): Record<string, unknown>[] {
  const { contributions, member_contributions: members } = preview;
  if (Array.isArray(contributions) && contributions.length) return contributions.filter(isRecord);
  if (isRecord(members) && Object.keys(members).length) {
    return Object.entries(members).map(([id, value]) =>
      isRecord(value) ? { member_id: id, ...value } : { member_id: id, amount: value },
    );
  }
  return preview.scope ? [] : [preview];
}
