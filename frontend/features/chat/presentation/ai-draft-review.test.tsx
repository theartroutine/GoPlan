import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import { AIActionCard } from "./ai-action-card";

const api = vi.hoisted(() => ({
  confirmAIActionDraft: vi.fn(),
  cancelAIActionDraft: vi.fn(),
  patchAIActionDraft: vi.fn(),
  getAIActionDraft: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
const invalidate = vi.hoisted(() => vi.fn());
vi.mock("@/features/chat/infrastructure/ai-action-drafts-api", () => api);
vi.mock("@/features/trips/presentation/trip-tab-data", () => ({
  useInvalidateTripTab: () => invalidate,
}));
vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({ refresh, data: { trip: { timezone: "America/New_York", currency_code: "USD" }, members: [{ user: { id: "private-id", display_name: "Lee Bay" } }] } }),
}));

function draft(overrides: Partial<AIActionDraft> = {}): AIActionDraft {
  return {
    id: "one", action_type: "expense.update", required_confirmation: "CAPTAIN",
    status: "READY", can_confirm: true, can_cancel: true, can_edit: false,
    display: { icon: "expense", kicker: "Expense", title: "New fare", tone: "update",
      hero: { kind: "amount", value: "12.50", currency: "USD" } },
    preview: { target_title: "Old fare", expense_id: "private-id" },
    error_code: "", error_detail: "", result: {}, summary: "", missing_fields: [],
    updated_at: "2026-01-01T00:00:00.000001+00:00", created_at: "", expires_at: "",
    ...overrides,
  };
}
const editable = draft({
  status: "NEEDS_INFO", can_edit: true, can_confirm: false,
  missing_fields: [{ name: "title", label: "Title" }],
});
const later = "2026-01-01T00:00:00.000002+00:00";
const card = (value: AIActionDraft) => <AIActionCard tripId="trip" draft={value} onDraftChanged={vi.fn()} />;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => vi.resetAllMocks());

it("names the change, keeps identifiers private and invalidates on real Django confirmation", async () => {
  render(card(draft()));
  expect(screen.getByText("Update expense")).toBeVisible();
  expect(screen.getByText("Old fare")).toBeVisible();
  expect(screen.getByText("New fare")).toBeVisible();
  expect(document.body).not.toHaveTextContent("private-id");
  api.confirmAIActionDraft.mockResolvedValue({ draft: draft({ status: "CONFIRMED" }) });
  fireEvent.click(button("Confirm"));
  expect(await screen.findByText("Changes applied.")).toBeVisible();
  expect(invalidate).toHaveBeenCalledWith("expenses");
});

it("blocks a second write while saving, even if realtime already reports ready", async () => {
  const save = Promise.withResolvers<{ draft: AIActionDraft }>();
  api.patchAIActionDraft.mockReturnValue(save.promise);
  const { rerender } = render(card(editable));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Ticket" } });
  expect(screen.getByText(/Unsaved changes/)).toBeVisible();
  fireEvent.click(button("Save info"));
  rerender(card(draft({ updated_at: later })));
  expect(document.querySelector("button:enabled")).toBeNull();
  rerender(card(draft({ status: "CANCELLED", updated_at: "2026-01-01T00:00:00.000003+00:00" })));
  await act(async () => save.resolve({ draft: draft({ updated_at: later }) }));
  expect(screen.getByText("Cancelled")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(api.patchAIActionDraft).toHaveBeenCalledTimes(1);
  expect(api.confirmAIActionDraft).not.toHaveBeenCalled();
});

it("preserves a local edit on equal snapshots and asks for review on a concurrent update", () => {
  const { rerender } = render(card(editable));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Ticket" } });
  rerender(card({ ...editable }));
  expect(screen.getByLabelText("Title")).toHaveValue("Ticket");
  rerender(card(draft({ updated_at: later })));
  expect(screen.getByRole("alert")).toHaveTextContent(/changed/);
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  fireEvent.click(button("Review latest"));
  expect(button("Confirm")).toBeEnabled();
});

it.each([draft(), editable])("offers cancellation for an unverifiable $status split", (value) => {
  render(card({ ...value, action_type: "expense.create", preview: { split_unavailable: true } }));
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(button("Cancel")).toBeEnabled();
  expect(screen.getByRole("status")).toHaveTextContent("Ask GoPlanAI for a new expense draft.");
});

it("shows how to replace an invalid legacy expense draft without retrying the write", async () => {
  const detail = "Ask for a new draft with an expense name of 1 to 120 characters.";
  api.confirmAIActionDraft.mockRejectedValue({ response: { status: 409, data: { error_code: "AI_DRAFT_NOT_READY", detail } } });
  render(card(draft()));
  fireEvent.click(button("Confirm"));
  expect(await screen.findByRole("alert")).toHaveTextContent(detail);
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(api.confirmAIActionDraft).toHaveBeenCalledTimes(1);
});

it("reconciles an ambiguous confirmation by GET without resubmitting", async () => {
  api.confirmAIActionDraft.mockRejectedValue(new Error("offline"));
  api.getAIActionDraft.mockResolvedValue({ draft: draft({ status: "CONFIRMED", updated_at: later }) });
  render(card(draft()));
  fireEvent.click(button("Confirm"));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh draft" }));
  expect(await screen.findByText("Changes applied.")).toBeVisible();
  expect(api.confirmAIActionDraft).toHaveBeenCalledTimes(1);
  expect(api.getAIActionDraft).toHaveBeenCalledWith("trip", "one");
});

it("keeps transfer decisions separate and locks a denied action until refresh", async () => {
  api.confirmAIActionDraft.mockRejectedValue({ response: { status: 403, data: { error_code: "AI_DRAFT_FORBIDDEN" } } });
  render(<>{card(draft({ action_type: "settlement.transfer.mark_sent", required_confirmation: "TRANSFER_PAYER" }))}
    {card(draft({ id: "two", action_type: "settlement.transfer.confirm_received",
      required_confirmation: "TRANSFER_RECIPIENT", can_confirm: false, can_cancel: false }))}</>);
  const recipient = within(screen.getByRole("group", { name: "Confirm receipt" }));
  expect(recipient.getByText(/recipient/i)).toBeVisible();
  expect(recipient.queryByRole("button", { name: "Confirm" })).toBeNull();
  fireEvent.click(button("Confirm"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/permission/);
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
});

it("preserves input after a failed save and refresh, then discards it without cancelling", async () => {
  api.patchAIActionDraft.mockRejectedValue(new Error("offline"));
  api.getAIActionDraft.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ draft: editable });
  render(card(editable));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Ticket" } });
  fireEvent.click(button("Save info"));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh draft" }));
  await screen.findByRole("button", { name: "Discard edits" });
  expect(screen.getByLabelText("Title")).toHaveValue("Ticket");
  expect(button("Save info")).toBeEnabled();
  fireEvent.click(button("Discard edits"));
  expect(screen.getByLabelText("Title")).toHaveValue("");
  expect(button("Cancel")).toBeEnabled();
  expect(api.cancelAIActionDraft).not.toHaveBeenCalled();
});

it("explains a stale execution without showing server internals or reviving old actions", async () => {
  const failed = draft({ status: "FAILED", error_code: "AI_DRAFT_STALE", error_detail: "private-id", updated_at: later });
  api.confirmAIActionDraft.mockRejectedValue({ response: { status: 409, data: { draft: failed } } });
  const { rerender } = render(card(draft()));
  fireEvent.click(button("Confirm"));
  await screen.findByText(/record changed/);
  rerender(card(draft()));
  expect(document.body).not.toHaveTextContent("private-id");
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps trip calendar dates when the browser is ahead of the trip timezone", () => {
  render(card({
    ...editable, action_type: "timeline.activity.create",
    missing_fields: [{ name: "time_range", label: "Time", type: "time_range",
      constraints: { section_date: "2026-06-01", section_index: 1 } }],
  }));
  expect(screen.getByText(/Day 1 · Mon, Jun 01/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "10:00" } });
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "11:00" } });
  expect(button("Save info")).toBeDisabled();
  fireEvent.click(button("Discard edits"));
  expect(screen.getByLabelText("Start")).toHaveValue("");
});

it("shows explicit contributions with member names and amounts instead of raw identifiers", () => {
  render(card(draft({
    action_type: "expense.contribution.set",
    display: { icon: "expense", tone: "update", kicker: "Expense", title: "Ferry" },
    preview: { contributions: [{ user_id: "private-id", amount: "1250.25" }] },
  })));
  expect(screen.getByText("Lee Bay")).toBeVisible();
  expect(screen.getByText("1,250.25 USD")).toBeVisible();
  expect(document.body).not.toHaveTextContent("private-id");
});

it("unlocks both time inputs after one correction and reports errors outside the form", async () => {
  const fields = [
    { name: "start_time", label: "Start time" },
    { name: "end_time", label: "End time" },
  ];
  const rejected = (field_errors: Record<string, string>) => ({
    response: { status: 400, data: { error_code: "FIELD_VALIDATION_FAILED", field_errors } },
  });
  api.patchAIActionDraft.mockRejectedValueOnce(rejected({
    start_time: "Invalid start", end_time: "Invalid end",
  })).mockRejectedValueOnce(rejected({ time_mode: "Choose a time mode." }));
  render(card({ ...editable, action_type: "timeline.activity.update", missing_fields: fields }));
  fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "10:00" } });
  fireEvent.change(screen.getByLabelText("End time"), { target: { value: "09:00" } });
  fireEvent.click(button("Save info"));
  await screen.findByText("Invalid start");
  fireEvent.change(screen.getByLabelText("End time"), { target: { value: "11:00" } });
  expect(button("Save info")).toBeEnabled();
  fireEvent.click(button("Save info"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a time mode.");
});

it("locks a closed trip even when the draft snapshot still grants permission", async () => {
  api.confirmAIActionDraft.mockRejectedValue({ response: { status: 409, data: { error_code: "TRIP_TERMINAL" } } });
  render(card(draft()));
  fireEvent.click(button("Confirm"));
  await screen.findByText("This trip is read-only.");
  expect(screen.queryByRole("button")).toBeNull();
  expect(refresh).toHaveBeenCalledWith({ background: true });
});

it("shows an explicit description removal even for a previously stored display", () => {
  const { rerender } = render(card(draft({ preview: { description: "" } })));
  expect(screen.getByText("Description")).toBeVisible();
  expect(screen.getByText("Cleared")).toBeVisible();
  rerender(card(draft({ preview: { title: "New fare" } })));
  expect(screen.queryByText("Cleared")).toBeNull();
});
