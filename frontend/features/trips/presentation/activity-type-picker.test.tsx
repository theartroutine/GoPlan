import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import type { TimelineCustomTypeMeta } from "@/features/trips/domain/types";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { ActivityTypePicker } from "./activity-type-picker";

const api = vi.hoisted(() => ({
  bffCreateTimelineCustomType: vi.fn(),
  bffPatchTimelineCustomType: vi.fn(),
  bffDeleteTimelineCustomType: vi.fn(),
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => api);

const coffee: TimelineCustomTypeMeta = {
  id: "c", name: "Coffee", normalized_name: "coffee", icon_key: "cup", color_token: "amber", is_active: true,
};
const paused = { ...coffee, id: "p", name: "Bus stop", normalized_name: "bus-stop", is_active: false };
const props = {
  id: "type", tripId: "one", canManage: true, onChange: vi.fn(), onTypesChanged: vi.fn(), onBusyChange: vi.fn(),
  systemTypes: [{ code: "FOOD", label: "Food", color_token: "rose", icon_key: "utensils" }],
  customTypes: [coffee, paused],
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const search = () => screen.getByRole("textbox", { name: "Search types" });
const type = (value: string) => fireEvent.change(search(), { target: { value } });

function Form(overrides: Partial<ComponentProps<typeof ActivityTypePicker>>) {
  const [value, setValue] = useState("system:FOOD");
  return (
    <>
      <label htmlFor="type">Type *</label>
      <ActivityTypePicker {...props} value={value} onChange={(next) => { setValue(next); props.onChange(next); }} {...overrides} />
    </>
  );
}

beforeEach(() => vi.resetAllMocks());

it("uses arrow keys and keeps Escape inside the nested picker, retaining the activity draft", async () => {
  const close = vi.fn();
  const submit = vi.fn();
  render(
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogTitle>Add Activity</DialogTitle><DialogDescription>New stop</DialogDescription>
        <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <input aria-label="Title" defaultValue="Lunch" />
          <Form />
        </form>
      </DialogContent>
    </Dialog>,
  );
  const trigger = button("Type *");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(search()).toHaveFocus();
  fireEvent.keyDown(search(), { key: "ArrowDown" });
  expect(button("Food")).toHaveFocus();
  fireEvent.keyDown(button("Food"), { key: "ArrowDown" });
  expect(button("Coffee")).toHaveFocus();
  fireEvent.keyDown(button("Coffee"), { key: "Escape" });
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Title")).toHaveValue("Lunch");
  fireEvent.click(trigger);
  type("Cof");
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(trigger).toHaveTextContent("Coffee");
  expect(props.onChange).toHaveBeenCalledWith("custom:c");
  expect(submit).not.toHaveBeenCalled();
  expect(api.bffCreateTimelineCustomType).not.toHaveBeenCalled();
});

it("creates only on an explicit action, locks duplicate submissions and immediately selects the server id", async () => {
  const request = Promise.withResolvers<{ custom_type: TimelineCustomTypeMeta }>();
  api.bffCreateTimelineCustomType.mockReturnValueOnce(request.promise);
  render(<Form />);
  const trigger = button("Type *");
  fireEvent.click(trigger);
  type("  Cà phê  ");
  fireEvent.keyDown(search(), { key: "Enter", isComposing: true });
  expect(api.bffCreateTimelineCustomType).not.toHaveBeenCalled();
  const create = button("Create “Cà phê”");
  fireEvent.keyDown(search(), { key: "Enter" });
  fireEvent.click(create);
  expect(search()).toHaveAttribute("readonly");
  expect(create).toBeDisabled();
  expect(props.onBusyChange).toHaveBeenLastCalledWith(true);
  expect(api.bffCreateTimelineCustomType).toHaveBeenCalledExactlyOnceWith("one", { name: "Cà phê" });
  fireEvent.keyDown(search(), { key: "Escape" });
  expect(search()).toBeVisible();
  await act(async () => request.resolve({ custom_type: { ...coffee, id: "new", name: "Cà phê", normalized_name: "cà-phê" } }));
  expect(trigger).toHaveTextContent("Cà phê");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(props.onChange).toHaveBeenCalledExactlyOnceWith("custom:new");
  expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  expect(props.onTypesChanged).toHaveBeenCalledOnce();
});

it("blocks duplicate and invalid names and retains input and focus after rejection", async () => {
  api.bffCreateTimelineCustomType.mockRejectedValueOnce({ response: { data: { detail: "Already taken" } } });
  render(<Form />);
  fireEvent.click(button("Type *"));
  for (const name of [" Food ", " COFFEE ", "bus  Stop", "...", "a".repeat(41)]) {
    type(name);
    expect(screen.queryByRole("button", { name: /Create/ })).toBeNull();
  }
  type("Museum");
  fireEvent.click(button("Create “Museum”"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Already taken");
  expect(search()).toHaveValue("Museum");
  expect(search()).toHaveFocus();
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onTypesChanged).not.toHaveBeenCalled();
});

it("shows an existing paused type without enabling assignment or management during permission loss", () => {
  const view = render(<Form value="custom:p" />);
  const trigger = button("Type *");
  expect(trigger).toHaveTextContent("Bus stopPaused");
  fireEvent.click(trigger);
  expect(button(/Bus stop Paused/)).toBeDisabled();
  fireEvent.click(button("Options for Bus stop"));
  expect(button("Resume")).toBeEnabled();
  view.rerender(<Form value="custom:p" canManage={false} />);
  expect(screen.queryByRole("button", { name: /Resume|Options|Delete/ })).toBeNull();
  type("Bakery");
  expect(screen.queryByRole("button", { name: /Create/ })).toBeNull();
  expect(api.bffPatchTimelineCustomType).not.toHaveBeenCalled();
});

it("renames and pauses a type using only its own options", async () => {
  const updated = { ...coffee, name: "Tea", normalized_name: "tea" };
  api.bffPatchTimelineCustomType.mockResolvedValueOnce({ custom_type: updated })
    .mockResolvedValueOnce({ custom_type: { ...updated, is_active: false } });
  render(<Form />);
  const trigger = button("Type *");
  fireEvent.click(trigger);
  fireEvent.click(button("Coffee"));
  fireEvent.click(trigger);
  fireEvent.click(button("Options for Coffee"));
  fireEvent.change(screen.getByLabelText("Type name"), { target: { value: "Tea" } });
  fireEvent.click(button("Rename"));
  await waitFor(() => expect(trigger).toHaveTextContent("Tea"));
  expect(api.bffPatchTimelineCustomType).toHaveBeenCalledWith("one", "c", { name: "Tea" });
  fireEvent.click(trigger);
  fireEvent.click(button("Options for Tea"));
  fireEvent.click(button("Pause"));
  await waitFor(() => expect(trigger).toHaveTextContent("Choose type"));
  expect(api.bffPatchTimelineCustomType).toHaveBeenLastCalledWith("one", "c", { is_active: false });
  expect(props.onChange).toHaveBeenLastCalledWith("");
});

it("requires delete confirmation and preserves the type when the server reports it is in use", async () => {
  api.bffDeleteTimelineCustomType.mockRejectedValueOnce({ response: { status: 409, data: { detail: "Still in use." } } });
  render(<Form />);
  fireEvent.click(button("Type *"));
  fireEvent.click(button("Options for Coffee"));
  fireEvent.click(button("Delete"));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Coffee");
  expect(button("Cancel")).toHaveFocus();
  fireEvent.click(button("Cancel"));
  expect(api.bffDeleteTimelineCustomType).not.toHaveBeenCalled();
  fireEvent.click(button("Delete"));
  fireEvent.click(button("Delete type"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Still in use.");
  expect(api.bffDeleteTimelineCustomType).toHaveBeenCalledExactlyOnceWith("one", "c");
  expect(screen.getByLabelText("Type name")).toHaveValue("Coffee");
  expect(props.onTypesChanged).not.toHaveBeenCalled();
});

it("resumes a paused type without choosing it, and clears only an explicitly deleted selection", async () => {
  api.bffPatchTimelineCustomType.mockResolvedValueOnce({ custom_type: { ...paused, is_active: true } });
  api.bffDeleteTimelineCustomType.mockResolvedValueOnce(undefined);
  render(<Form />);
  const trigger = button("Type *");
  fireEvent.click(trigger);
  fireEvent.click(button("Options for Bus stop"));
  fireEvent.click(button("Resume"));
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
  expect(api.bffPatchTimelineCustomType).toHaveBeenCalledExactlyOnceWith("one", "p", { is_active: true });
  expect(props.onChange).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(button("Bus stop"));
  fireEvent.click(trigger);
  fireEvent.click(button("Options for Bus stop"));
  fireEvent.click(button("Delete"));
  fireEvent.click(button("Delete type"));
  await waitFor(() => expect(trigger).toHaveTextContent("Choose type"));
  expect(api.bffDeleteTimelineCustomType).toHaveBeenCalledExactlyOnceWith("one", "p");
  expect(props.onChange).toHaveBeenLastCalledWith("");
  expect(props.onTypesChanged).toHaveBeenCalledTimes(2);
});

it("retains a query during refresh but never carries a late creation into another trip", async () => {
  const request = Promise.withResolvers<{ custom_type: TimelineCustomTypeMeta }>();
  api.bffCreateTimelineCustomType.mockReturnValueOnce(request.promise);
  const view = render(<Form />);
  fireEvent.click(button("Type *"));
  type("Cafe");
  view.rerender(<Form disabled />);
  expect(search()).toHaveValue("Cafe");
  expect(button("Create “Cafe”")).toBeDisabled();
  view.rerender(<Form />);
  fireEvent.click(button("Create “Cafe”"));
  view.rerender(<Form tripId="two" />);
  await act(async () => request.resolve({ custom_type: { ...coffee, name: "Cafe", id: "new" } }));
  expect(button("Type *")).toHaveTextContent("Food");
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onTypesChanged).not.toHaveBeenCalled();
});

it("preserves the original assigned type when pausing it during an activity edit", async () => {
  api.bffPatchTimelineCustomType.mockResolvedValueOnce({ custom_type: { ...coffee, is_active: false } });
  const view = render(<Form keepValue="custom:c" value="custom:c" />);
  const trigger = button("Type *");
  fireEvent.click(trigger);
  fireEvent.click(button("Options for Coffee"));
  view.rerender(<Form keepValue="custom:c" value="custom:c" refreshing />);
  expect(button("Pause")).toBeDisabled();
  expect(screen.getByLabelText("Type name")).toHaveValue("Coffee");
  view.rerender(<Form keepValue="custom:c" value="custom:c" />);
  fireEvent.click(button("Pause"));
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
  expect(props.onChange).not.toHaveBeenCalled();
  expect(trigger).toHaveAccessibleDescription(/Coffee.*Paused/);
  fireEvent.click(trigger);
  expect(button(/Coffee Paused/)).toBeEnabled();
});
