import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { Checklist } from "@/features/checklists/domain/checklist";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { ChecklistPanel } from "./trip-checklist";
import { TripDraftsProvider } from "@/features/trips/presentation/trip-drafts";

vi.mock("@/features/checklists/infrastructure/checklist-api", () => ({
  getChecklist: vi.fn(),
  changeChecklist: vi.fn(),
}));

const list: Checklist = {
  membership_id: "me", writable: true, can_manage: true,
  members: [{ id: "me", name: "Lee", tag: null }],
  tasks: [{ id: "1", title: "Book ferry", version: 1, assignee_id: "me", completed_at: null }],
};
const button = (name: string) => screen.getByRole("button", { name });

function assign(name: string) {
  fireEvent.keyDown(button("Assigned to"), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
}

beforeEach(() => vi.resetAllMocks());

it("offers an unsent task on return only after a fresh authorized read", async () => {
  vi.mocked(getChecklist).mockResolvedValue(list);
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <ChecklistPanel tripId="trip" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book bus" } });
  assign("Lee");
  view.rerender(visit(false));
  view.rerender(visit(true));
  expect(screen.queryByLabelText("Task name")).toBeNull();
  fireEvent.click(await screen.findByText("Resume task"));
  expect(screen.getByLabelText("Task name")).toHaveValue("Book bus");
  expect(button("Assigned to")).toHaveAccessibleDescription("Lee");
  view.rerender(visit(false));
  vi.mocked(getChecklist).mockResolvedValueOnce({ ...list, can_manage: false });
  view.rerender(visit(true));
  await screen.findByRole("checkbox");
  expect(screen.queryByText("Resume task")).toBeNull();
  view.rerender(visit(false));
  view.rerender(visit(true));
  expect(await screen.findByText("Add task")).toBeVisible();
  expect(changeChecklist).not.toHaveBeenCalled();
});

it("keeps a draft and its request id through a lost response and blocks duplicate submission", async () => {
  const pending = Promise.withResolvers<Checklist>();
  vi.mocked(getChecklist).mockResolvedValue({ ...list, tasks: [] });
  vi.mocked(changeChecklist).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(list);
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book ferry" } });
  assign("Lee");
  fireEvent.click(button("Save task"));
  expect(button("Saving...")).toBeDisabled();
  expect(screen.getByLabelText("Task name")).toBeDisabled();
  await act(async () => pending.reject(new Error("Offline")));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
  expect(screen.getByLabelText("Task name")).toHaveValue("Book ferry");
  fireEvent.click(button("Save task"));
  expect(await screen.findByText("Book ferry")).toBeVisible();
  const [first, retry] = vi.mocked(changeChecklist).mock.calls;
  expect(first[1]).toEqual(retry[1]);
  expect(first[1]).toMatchObject({ kind: "create", details: { title: "Book ferry", assignee_id: "me" } });
});

it("keeps the new task and requires a fresh owner if the assignee has left", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockResolvedValue({ ...list, members: [] });
  vi.mocked(changeChecklist).mockRejectedValueOnce({
    response: { status: 400, data: { error_code: "INVALID_ASSIGNEE", detail: "Choose an active member." } },
  }).mockResolvedValueOnce(list);
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Bring tickets" } });
  assign("Lee");
  fireEvent.click(button("Save task"));
  expect(await screen.findByText("Choose a new assignee")).toBeVisible();
  expect(screen.getByLabelText("Task name")).toHaveValue("Bring tickets");
  expect(button("Save task")).toBeDisabled();
  assign("Unassigned");
  fireEvent.click(button("Save task"));
  await screen.findByText("Add task");
  const [first, retry] = vi.mocked(changeChecklist).mock.calls;
  expect(retry[1]).toEqual({ ...first[1], details: { title: "Bring tickets", assignee_id: null } });
});

it("refreshes after denial and removes stale editor and completion controls", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockResolvedValueOnce({
    ...list, can_manage: false, tasks: [{ ...list.tasks[0], assignee_id: null }],
  }).mockResolvedValueOnce({ ...list, can_manage: false, writable: false });
  vi.mocked(changeChecklist).mockRejectedValueOnce({ response: { status: 403, data: { detail: "Role changed" } } });
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit task: Book ferry" }));
  fireEvent.click(button("Save task"));
  expect(await screen.findByText("Unassigned", { selector: "span" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Role changed");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Add task")).toBeNull();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  fireEvent.click(button("Refresh checklist"));
  expect(await screen.findByText(/read-only/)).toBeVisible();
  expect(screen.getByRole("checkbox")).toBeDisabled();
});

it("revokes private data on a failed access check", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockRejectedValueOnce({ response: { status: 404 } });
  render(<TripPreviewProvider><ChecklistPanel tripId="trip" terminal={false} /></TripPreviewProvider>);
  await screen.findByText("Book ferry");
  fireEvent.click(button("Refresh checklist"));
  expect(await screen.findByText(/Trip access lost/)).toBeVisible();
  expect(screen.queryByText("Book ferry")).toBeNull();
});

it("distinguishes owners with the same display name", async () => {
  vi.mocked(getChecklist).mockResolvedValue({
    ...list,
    members: [{ id: "me", name: "Lee", tag: "lee#123456" }, { id: "other", name: "Lee", tag: "lee#654321" }],
  });
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  expect(await screen.findByText("Lee (lee#123456) (you)")).toBeVisible();
});

it("keeps an unsent task across a temporary refresh failure and requires a fresh assignee", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ ...list, members: [] });
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book train" } });
  assign("Lee");
  fireEvent(window, new Event("online"));
  fireEvent.click(await screen.findByText("Retry checklist"));
  await waitFor(() => expect(screen.queryByText("Retry checklist")).toBeNull());
  expect(screen.getByLabelText("Task name")).toHaveValue("Book train");
  expect(button("Save task")).toBeDisabled();
  assign("Unassigned");
  expect(button("Save task")).toBeEnabled();
});


it("opens a quick task in Mine with the right owner and keeps group progress across filters", async () => {
  vi.mocked(getChecklist).mockResolvedValue({ ...list, tasks: [
    ...list.tasks, { ...list.tasks[0], id: "2", title: "Other task", assignee_id: null, completed_at: "2026-12-14" },
  ] });
  render(<ChecklistPanel tripId="trip" terminal={false} myTasks />);
  expect(screen.getByRole("heading", { name: "Checklist" })).toBeVisible();
  expect(await screen.findByRole("progressbar")).toHaveAttribute("aria-valuetext", "1 of 2 done");
  expect(button("Mine")).toHaveFocus();
  expect(screen.queryByText("Other task")).toBeNull();
  fireEvent.click(button("Add task"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Task name")).toHaveFocus();
  expect(button("Assigned to")).toHaveAccessibleDescription("Lee");
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(button("Edit task: Book ferry")).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText("Task name"), { key: "Escape" });
  expect(button("Add task")).toHaveFocus();
  fireEvent.click(button("All"));
  expect(screen.getByText("Other task")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
  expect(vi.mocked(changeChecklist)).not.toHaveBeenCalled();
});

it("keeps completion separate from the assignee label and moves focus when an outstanding row disappears", async () => {
  vi.mocked(getChecklist).mockResolvedValue(list);
  vi.mocked(changeChecklist).mockResolvedValue({
    ...list, tasks: [{ ...list.tasks[0], completed_at: "2026-12-14" }],
  });
  render(<ChecklistPanel tripId="trip" terminal={false} />);
  fireEvent.click(await screen.findByText("Lee (you)"));
  expect(changeChecklist).not.toHaveBeenCalled();
  fireEvent.click(button("Outstanding"));
  fireEvent.click(screen.getByText("Book ferry"));
  expect(await screen.findByText("All tasks done.")).toBeVisible();
  expect(button("Outstanding")).toHaveFocus();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "1 of 1 done");
  expect(vi.mocked(changeChecklist).mock.calls[0][1]).toMatchObject({ kind: "complete", done: true });
});

it("keeps an unsent task on Escape and asks before Cancel discards it", async () => {
  vi.mocked(getChecklist).mockResolvedValue(list);
  render(<TripDraftsProvider><ChecklistPanel tripId="trip" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.keyDown(screen.getByLabelText("Task name"), { key: "Escape" });
  // An untouched form leaves nothing to resume.
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book bus" } });
  fireEvent.keyDown(screen.getByLabelText("Task name"), { key: "Escape" });
  fireEvent.click(await screen.findByText("Resume task"));
  expect(screen.getByLabelText("Task name")).toHaveValue("Book bus");

  fireEvent.click(button("Cancel"));
  expect(screen.getByRole("alertdialog", { name: "Discard changes?" })).toBeVisible();
  fireEvent.click(button("Keep Editing"));
  expect(screen.getByLabelText("Task name")).toHaveValue("Book bus");
  fireEvent.click(button("Cancel"));
  fireEvent.click(button("Discard"));
  fireEvent.click(await screen.findByText("Add task"));
  expect(screen.getByLabelText("Task name")).toHaveValue("");
  expect(changeChecklist).not.toHaveBeenCalled();
});

it("asks before discarding a resumed owner choice after the filter changes", async () => {
  vi.mocked(getChecklist).mockResolvedValue(list);
  render(<TripDraftsProvider><ChecklistPanel tripId="trip" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("Add task"));
  assign("Lee");
  fireEvent.keyDown(screen.getByLabelText("Task name"), { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "Mine" }));
  fireEvent.click(await screen.findByText("Resume task"));
  expect(button("Assigned to")).toHaveAccessibleDescription("Lee");
  fireEvent.click(button("Cancel"));
  expect(screen.getByRole("alertdialog", { name: "Discard changes?" })).toBeVisible();
});

it("skips unchanged rows when a draft starts or clears, then acts on the refreshed task", async () => {
  const title = vi.fn(() => "Book ferry");
  const updated = { ...list.tasks[0], title: "Book train", version: 2 };
  vi.mocked(getChecklist).mockResolvedValueOnce({
    ...list, tasks: [{ ...list.tasks[0], get title() { return title(); } }],
  }).mockResolvedValueOnce({ ...list, tasks: [updated] });
  vi.mocked(changeChecklist).mockResolvedValue(list);
  render(<TripDraftsProvider><ChecklistPanel tripId="trip" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("Add task"));
  const input = screen.getByLabelText("Task name");
  title.mockClear();
  fireEvent.change(input, { target: { value: "B" } });
  fireEvent.change(input, { target: { value: "" } });
  expect(title).not.toHaveBeenCalled();

  fireEvent(window, new Event("online"));
  const box = await screen.findByRole("checkbox", { name: "Book train" });
  expect(box).toBeDisabled();
  expect(button("Edit task: Book train")).toBeDisabled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(button("Add task")).toHaveFocus();
  expect(box).toBeEnabled();
  expect(box).not.toHaveAttribute("aria-disabled");
  fireEvent.click(box);
  await waitFor(() => expect(changeChecklist).toHaveBeenCalledOnce());
  expect(vi.mocked(changeChecklist).mock.calls[0][1]).toEqual({ kind: "complete", task: updated, done: true });
});

it("keeps rows disabled without rebuilding them while a new task is saving", async () => {
  const title = vi.fn(() => "Book ferry");
  const pending = Promise.withResolvers<Checklist>();
  vi.mocked(getChecklist).mockResolvedValue({
    ...list, tasks: [{ ...list.tasks[0], get title() { return title(); } }],
  });
  vi.mocked(changeChecklist).mockReturnValueOnce(pending.promise);
  render(<TripDraftsProvider><ChecklistPanel tripId="trip" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book train" } });
  title.mockClear();
  fireEvent.click(button("Save task"));
  expect(button("Saving...")).toBeDisabled();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(screen.getByRole("checkbox")).toHaveAttribute("aria-disabled", "true");
  expect(button("Delete task: Book ferry")).toBeDisabled();
  expect(title).not.toHaveBeenCalled();
  await act(async () => pending.reject(new Error("Offline")));
  expect(button("Save task")).toBeEnabled();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(title).not.toHaveBeenCalled();
});
