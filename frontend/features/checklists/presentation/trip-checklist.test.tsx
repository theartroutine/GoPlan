import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { Checklist } from "@/features/checklists/domain/checklist";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { TripChecklist } from "./trip-checklist";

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

beforeEach(() => vi.resetAllMocks());

it("loads on demand only after preview and ignores late data from a previous trip", async () => {
  const pending = Promise.withResolvers<Checklist>();
  vi.mocked(getChecklist).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...list, tasks: [] });
  const { rerender } = render(<TripChecklist tripId="one" blocked />);
  expect(button("Trip checklist")).toBeDisabled();
  rerender(<TripChecklist tripId="one" blocked={false} />);
  expect(getChecklist).not.toHaveBeenCalled();
  fireEvent.click(button("Trip checklist"));
  await waitFor(() => expect(getChecklist).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("status")).toHaveTextContent("Loading checklist...");
  rerender(<TripChecklist tripId="two" blocked={false} />);
  expect(await screen.findByText("No tasks yet.")).toBeVisible();
  expect(vi.mocked(getChecklist).mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => pending.resolve(list));
  expect(screen.queryByText("Book ferry")).toBeNull();
});

it("keeps a draft and its request id through a lost response and blocks duplicate submission", async () => {
  const pending = Promise.withResolvers<Checklist>();
  vi.mocked(getChecklist).mockResolvedValue({ ...list, tasks: [] });
  vi.mocked(changeChecklist).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(list);
  render(<TripChecklist tripId="trip" blocked={false} />);
  fireEvent.click(button("Trip checklist"));
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book ferry" } });
  fireEvent.change(screen.getByLabelText("Assigned to"), { target: { value: "me" } });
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

it("refreshes after denial and removes stale editor and completion controls", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockResolvedValueOnce({
    ...list, can_manage: false, tasks: [{ ...list.tasks[0], assignee_id: null }],
  }).mockResolvedValueOnce({ ...list, can_manage: false, writable: false });
  vi.mocked(changeChecklist).mockRejectedValueOnce({ response: { status: 403, data: { detail: "Role changed" } } });
  render(<TripChecklist tripId="trip" blocked={false} />);
  fireEvent.click(button("Trip checklist"));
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
  render(<TripPreviewProvider><TripChecklist tripId="trip" blocked={false} /></TripPreviewProvider>);
  fireEvent.click(button("Trip checklist"));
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
  render(<TripChecklist tripId="trip" blocked={false} />);
  fireEvent.click(button("Trip checklist"));
  expect(await screen.findByText("Lee (lee#123456) (you)")).toBeVisible();
});

it("keeps an unsent task across a temporary refresh failure and requires a fresh assignee", async () => {
  vi.mocked(getChecklist).mockResolvedValueOnce(list).mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ ...list, members: [] });
  render(<TripChecklist tripId="trip" blocked={false} initiallyOpen />);
  fireEvent.click(await screen.findByText("Add task"));
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "Book train" } });
  fireEvent.change(screen.getByLabelText("Assigned to"), { target: { value: "me" } });
  fireEvent(window, new Event("online"));
  fireEvent.click(await screen.findByText("Retry checklist"));
  await waitFor(() => expect(screen.queryByText("Retry checklist")).toBeNull());
  expect(screen.getByLabelText("Task name")).toHaveValue("Book train");
  expect(button("Save task")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Assigned to"), { target: { value: "" } });
  expect(button("Save task")).toBeEnabled();
});
