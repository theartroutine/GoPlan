import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OverviewDescriptionCard } from "./overview-description-card";

const api = vi.hoisted(() => ({
  update: vi.fn(),
  refresh: vi.fn(),
  trip: { id: "trip-1", status: "PLANNING", updated_at: "first" },
  membership: { role: "CAPTAIN", status: "ACTIVE" },
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({ bffUpdateTrip: api.update }));
vi.mock("./trip-context", () => ({
  useTripContext: () => ({
    refresh: api.refresh,
    data: { trip: api.trip, my_membership: api.membership },
  }),
}));

const props = { canEdit: true, description: "Meet at noon", tripId: "trip-1" };

function edit(text: string) {
  fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
  const input = screen.getByRole("textbox", { name: "Description" });
  fireEvent.change(input, { target: { value: text } });
  return input;
}

describe("OverviewDescriptionCard", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.trip = { id: "trip-1", status: "PLANNING", updated_at: "first" };
    api.membership = { role: "CAPTAIN", status: "ACTIVE" };
  });

  it("focuses the empty field, submits only the description and accepts later trip updates", async () => {
    api.update.mockResolvedValue({ trip: { description: "Hội An\nAt noon" } });
    const { rerender } = render(<OverviewDescriptionCard {...props} description={null} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("heading", { name: "About", level: 2 })).toBeVisible();
    const add = screen.getByRole("button", { name: "Add a description" });
    expect(add).toHaveTextContent("Not set yet");
    fireEvent.click(screen.getByText("Not set yet"));
    expect(screen.getByRole("heading", { name: "About", level: 2 })).toBeVisible();
    const input = screen.getByRole("textbox", { name: "Description" });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("maxlength", "180");
    expect(input).toHaveAttribute("placeholder", "Add a description");
    expect(input).toHaveAccessibleDescription("0/180");
    fireEvent.change(input, { target: { value: "  Hội An\nAt noon " } });
    expect(input).toHaveAccessibleDescription("17/180");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.update).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    const trigger = await screen.findByRole("button", { name: "Edit description" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAccessibleDescription("Hội An\nAt noon");
    expect(api.update).toHaveBeenCalledWith("trip-1", { description: "Hội An\nAt noon" });
    expect(api.refresh).toHaveBeenCalledWith({ background: true });
    api.trip.updated_at = "second";
    rerender(<OverviewDescriptionCard {...props} description="Meet at the bridge" />);
    expect(screen.getByText("Meet at the bridge")).toBeVisible();
  });

  it("restores focus and drops only the cancelled draft", () => {
    render(<OverviewDescriptionCard {...props} />);
    fireEvent.click(screen.getByText("Meet at noon"));
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("Meet at noon");
    fireEvent.change(input, { target: { value: "Not saved" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Edit description" })).toHaveFocus();
    fireEvent.click(screen.getByText("Meet at noon"));
    expect(screen.getByRole("textbox")).toHaveValue("Meet at noon");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("keeps a failed draft editable, retries in place and permits clearing", async () => {
    api.update.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ trip: { description: "" } });
    render(<OverviewDescriptionCard {...props} />);
    const field = edit("New plan");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    expect(field).toHaveValue("New plan");
    expect(field).toHaveFocus();
    expect(api.refresh).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(await screen.findByRole("button", { name: "Add a description" })).toBeVisible();
    expect(api.update).toHaveBeenLastCalledWith("trip-1", { description: "" });
  });

  it.each([
    ["MEMBER", "PLANNING"], ["CAPTAIN", "CANCELLED"], ["CAPTAIN", "COMPLETED"],
  ])("drops unsaved changes after a transition to %s / %s", (role, status) => {
    const { rerender } = render(<OverviewDescriptionCard {...props} />);
    edit("Private draft");
    api.membership.role = role;
    api.trip.status = status;
    rerender(<OverviewDescriptionCard {...props} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Meet at noon")).toBeVisible();
    api.membership.role = "CAPTAIN";
    api.trip.status = "ONGOING";
    rerender(<OverviewDescriptionCard {...props} />);
    fireEvent.click(screen.getByText("Meet at noon"));
    expect(screen.getByRole("textbox")).toHaveValue("Meet at noon");
  });

  it("honors the caller's edit guard and hides private content after losing membership", () => {
    const { rerender } = render(<OverviewDescriptionCard {...props} description="" canEdit={false} />);
    expect(screen.getByText("Not set yet")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<OverviewDescriptionCard {...props} canEdit={false} />);
    expect(screen.getByText("Meet at noon")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    api.membership.status = "LEFT";
    rerender(<OverviewDescriptionCard {...props} />);
    expect(screen.queryByText("Meet at noon")).toBeNull();
  });

  it.each([[403, "NOT_CAPTAIN"], [404, "TRIP_NOT_FOUND"], [409, "TRIP_TERMINAL"]])(
    "blocks stale editing after %s and rechecks access",
    async (status, code) => {
      api.update.mockRejectedValue({ response: { status, data: { error_code: code } } });
      render(<OverviewDescriptionCard {...props} />);
      edit("Private draft");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.refresh).toHaveBeenCalledOnce());
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("does not apply a late save to another trip", async () => {
    const request = Promise.withResolvers<{ trip: { description: string } }>();
    api.update.mockReturnValue(request.promise);
    const { rerender } = render(<OverviewDescriptionCard {...props} />);
    const field = edit("First trip only");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(field).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(api.update).toHaveBeenCalledOnce();
    api.trip.id = "trip-2";
    rerender(<OverviewDescriptionCard {...props} tripId="trip-2" description="New trip" />);
    await act(async () => request.resolve({ trip: { description: "First trip only" } }));
    expect(screen.getByText("New trip")).toBeVisible();
    expect(screen.queryByText("First trip only")).toBeNull();
    expect(api.refresh).not.toHaveBeenCalled();
  });
});
