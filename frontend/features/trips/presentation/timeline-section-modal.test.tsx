import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { TimelineSectionModal } from "./timeline-section-modal";
import { buildTimelineSection } from "./timeline-test-helpers";

const props = {
  open: true,
  mode: "create",
  initialDate: "2026-12-20",
  tripStart: "2026-12-18",
  tripEnd: "2026-12-20",
  onOpenChange: vi.fn(),
  onSubmit: vi.fn(),
} as const;

it("focuses the required date first and explains a missing date without requiring a name", () => {
  const submit = vi.fn();
  render(<TimelineSectionModal {...props} initialDate={undefined} onSubmit={submit} />);
  const name = screen.getByRole("textbox", { name: "Day name" });
  const date = screen.getByRole("button", { name: "Pick a date" });
  expect(date).toHaveFocus();
  expect(name).not.toBeRequired();
  expect(name).toHaveAttribute("maxlength", "120");
  const add = screen.getByRole("button", { name: "Add day" });
  add.focus();
  fireEvent.click(add);
  expect(date).toHaveFocus();
  expect(date).toHaveAccessibleDescription("Choose a date for this day.");
  expect(name).not.toHaveAttribute("aria-invalid");
  expect(submit).not.toHaveBeenCalled();
});

it.each([
  ["2026-12-18", "Day 1"],
  ["2026-12-20", "Day 3"],
  ["2026-12-17", "Thursday, Dec 17"],
  ["2026-12-21", "Monday, Dec 21"],
])("suggests and submits a name for %s when left blank", (date, suggestion) => {
  const submit = vi.fn();
  render(<TimelineSectionModal {...props} initialDate={date} onSubmit={submit} />);
  const name = screen.getByRole("textbox", { name: "Day name" });
  expect(name).toHaveAttribute("placeholder", suggestion);
  expect(name).toHaveValue("");
  fireEvent.change(name, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Add day" }));
  expect(submit).toHaveBeenCalledWith({ label: suggestion, section_date: date });
});

it("updates the suggestion after picking a new date without replacing a typed name", () => {
  const submit = vi.fn();
  render(<TimelineSectionModal {...props} initialDate="2026-12-18" onSubmit={submit} />);
  const name = screen.getByRole("textbox", { name: "Day name" });
  fireEvent.change(name, { target: { value: " My market " } });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T12:00:00") });
  try {
    fireEvent.click(screen.getByRole("button", { name: /Selected December 18th/ }));
    fireEvent.click(screen.getByText("20"));
  } finally {
    vi.useRealTimers();
  }
  expect(name).toHaveAttribute("placeholder", "Day 3");
  expect(name).toHaveValue(" My market ");
  fireEvent.click(screen.getByRole("button", { name: "Add day" }));
  expect(submit).toHaveBeenCalledWith({ label: "My market", section_date: props.initialDate });
});

it("preserves an existing name if cleared and keeps the draft on a conflicting edit", () => {
  const initial = buildTimelineSection({ section_date: props.initialDate, label: "Chợ đêm" });
  const submit = vi.fn();
  const editing = { ...props, mode: "edit" as const, initial, initialDate: undefined, onSubmit: submit };
  const { rerender } = render(<TimelineSectionModal {...editing} />);
  expect(screen.getByRole("dialog", { name: "Edit Day" })).toBeVisible();
  const name = screen.getByRole("textbox", { name: "Day name" });
  expect(name).toHaveValue("Chợ đêm");
  fireEvent.change(name, { target: { value: "" } });
  expect(name).toHaveAttribute("placeholder", "Chợ đêm");
  fireEvent.click(screen.getByRole("button", { name: "Save day" }));
  expect(submit).toHaveBeenCalledWith({ label: "Chợ đêm" });
  fireEvent.change(name, { target: { value: "My revision" } });
  rerender(<TimelineSectionModal {...editing} errorMessage="This day changed." />);
  expect(screen.getByRole("alert")).toHaveTextContent("This day changed.");
  expect(name).toHaveValue("My revision");
  expect(submit).toHaveBeenCalledOnce();
});

it("focuses the label and keeps a draft when its prefilled date becomes unavailable", () => {
  const submit = vi.fn();
  const { rerender } = render(<TimelineSectionModal {...props} onSubmit={submit} />);
  const label = screen.getByRole("textbox", { name: "Day name" });
  expect(label).toHaveFocus();
  fireEvent.change(label, { target: { value: "Chợ đêm" } });
  const date = screen.getByRole("button", { name: /Selected December 20th, 2026/ });
  rerender(<TimelineSectionModal {...props} onSubmit={submit} unavailableSectionDates={[props.initialDate]} />);
  expect(date).toHaveAttribute("aria-invalid", "true");
  expect(date).toHaveAccessibleDescription("This date already has a timeline day.");
  expect(screen.getByRole("button", { name: "Add day" })).toBeDisabled();
  expect(label).toHaveValue("Chợ đêm");
  expect(submit).not.toHaveBeenCalled();
  rerender(<TimelineSectionModal {...props} onSubmit={submit} />);
  expect(date).not.toHaveAttribute("aria-invalid");
  fireEvent.click(screen.getByRole("button", { name: "Add day" }));
  expect(submit).toHaveBeenCalledWith({ label: "Chợ đêm", section_date: props.initialDate });
});

it("guards keyboard dismissal and requires explicit discard", () => {
  const close = vi.fn();
  render(<TimelineSectionModal {...props} onOpenChange={close} />);
  const input = screen.getByRole("textbox", { name: "Day name" });
  fireEvent.change(input, { target: { value: "Keep this" } });
  fireEvent.keyDown(input, { key: "Escape" });
  const warning = within(screen.getByRole("alertdialog", { name: "Discard changes?" }));
  fireEvent.click(warning.getByRole("button", { name: "Keep Editing" }));
  expect(input).toHaveValue("Keep this");
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(close).toHaveBeenCalledWith(false);
});
