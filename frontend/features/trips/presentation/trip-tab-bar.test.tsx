import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { secondaryTripLabel, TripTabBar } from "./trip-tab-bar";

const navigation = vi.hoisted(() => ({
  pathname: "/trips/trip-1/photos",
  membership: "ACTIVE",
  counts: {
    role: "CAPTAIN",
    status: "PLANNING",
    unvoted_polls: 2,
    assigned_tasks: 3,
    review_proposals: 1,
  },
}));

vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("./trip-context", () => ({
  useTripContext: () => ({
    tripId: "trip-1",
    data: {
      trip: { id: "trip-1", status: "PLANNING" },
      my_membership: { status: navigation.membership, role: navigation.counts.role },
    },
  }),
}));
vi.mock("./trip-attention", async (importOriginal) => ({
  ...await importOriginal<typeof import("./trip-attention")>(),
  useTripAttention: () => ({ counts: navigation.counts }),
}));

describe("TripTabBar", () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    navigation.pathname = "/trips/trip-1/photos";
    navigation.membership = "ACTIVE";
    navigation.counts.role = "CAPTAIN";
    history.replaceState(null, "", navigation.pathname);
  });

  it("groups the ten destinations and marks the current section on a nested route", () => {
    navigation.pathname = "/trips/trip-1/expenses/report";
    render(<TripTabBar />);
    const nav = within(screen.getByRole("navigation", { name: "Trip" }));
    // jsdom does not apply container queries, so exclude the dock-only Timeline.
    const dockTimeline = nav.getByRole("link", { name: "Timeline" });
    expect(dockTimeline).toHaveAttribute("href", "/trips/trip-1/timeline");
    const links = nav.getAllByRole("link").filter((link) => link !== dockTimeline);
    const labels = ["Overview", "Schedule", "Checklist", "Documents", "Expenses", "Chat", "Members", "Polls", "Photos", "Memories"];
    expect(links).toHaveLength(labels.length);
    labels.forEach((label, index) => {
      expect(links[index]).toHaveAccessibleName(label);
      const path = label === "Schedule" ? "timeline" : label.toLowerCase();
      expect(links[index]).toHaveAttribute("href", `/trips/trip-1/${path}`);
    });
    expect(nav.getByRole("link", { current: "page" })).toHaveAccessibleName("Expenses");
    expect(secondaryTripLabel("expenses")).toBeUndefined();
    expect(nav.getByRole("button", { name: "Menu" })).not.toHaveAttribute("aria-current");
    expect(nav.queryByRole("button", { name: "Leave Trip" })).toBeNull();
  });

  it.each([
    ["timeline", "Schedule"],
    ["checklist", "Checklist"],
    ["documents", "Documents"],
  ])("marks %s in a fixed Timeline group and keeps the compact destination", (path, label) => {
    navigation.pathname = `/trips/trip-1/${path}`;
    render(<TripTabBar />);
    const group = within(screen.getByRole("group", { name: "Timeline" }));
    expect(group.getByRole("heading", { name: "Timeline" })).toBeVisible();
    expect(group.queryByRole("button")).toBeNull();
    expect(group.getAllByRole("link")).toHaveLength(3);
    expect(group.getByRole("link", { current: "page" })).toHaveAccessibleName(label);
    const compact = path === "timeline"
      ? screen.getByRole("link", { name: "Timeline" })
      : screen.getByRole("button", { name: "Menu" });
    expect(compact).toHaveAttribute("aria-current", path === "timeline" ? "page" : "true");
  });

  it("only marks the tools which own the pending work", () => {
    const { rerender } = render(<TripTabBar />);
    expect(screen.getByRole("link", { name: "Polls" })).toHaveAccessibleDescription("Polls awaiting your vote: 2");
    expect(screen.getByRole("link", { name: "Checklist" })).toHaveAccessibleDescription("Incomplete tasks assigned to you: 3");
    for (const name of ["Overview", "Timeline", "Schedule"]) {
      expect(screen.getByRole("link", { name })).not.toHaveAttribute("aria-describedby");
    }
    const expenses = screen.getByRole("link", { name: "Expenses" });
    expect(expenses).toHaveAccessibleDescription("Expense proposals to review: 1");
    navigation.counts.role = "MEMBER";
    rerender(<TripTabBar />);
    expect(expenses).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
  });

  it.each(["Escape", "Back", "Close menu"])("dismisses the single menu with %s and restores focus", async (action) => {
    render(<TripTabBar />);
    const trigger = screen.getByRole("button", { name: "Menu" });
    expect(trigger).toHaveAttribute("aria-current", "true");
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Trip menu" });
    const menu = within(dialog);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const close = menu.getByRole("button", { name: "Close menu" });
    expect(close).toHaveFocus();
    const links = menu.getAllByRole("link");
    const labels = ["Polls", "Checklist", "Documents", "Members", "Photos", "Memories"];
    expect(links).toHaveLength(labels.length);
    labels.forEach((label, index) => {
      expect(links[index]).toHaveAccessibleName(label);
      expect(secondaryTripLabel(label.toLowerCase())).toBe(label);
      expect(links[index]).toHaveAttribute("href", `/trips/trip-1/${label.toLowerCase()}`);
    });
    expect(menu.getByRole("link", { current: "page" })).toHaveAccessibleName("Photos");
    expect(links[0]).toHaveAccessibleDescription("Polls awaiting your vote: 2");
    if (action === "Back") history.back();
    else if (action === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
    else fireEvent.click(close);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(location.pathname).toBe(navigation.pathname);
    expect(history.state?.tripMenu).toBeUndefined();
  });

  it("closes immediately and pops only once before the browser handles Back", () => {
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    render(<TripTabBar />);
    const trigger = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    act(() => {
      fireEvent.keyDown(dialog, { key: "Escape" });
      fireEvent.keyDown(dialog, { key: "Escape" });
    });
    expect(back).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("closes without leaving the page if another action replaced its history entry", () => {
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    render(<TripTabBar />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    history.replaceState(null, "");
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(back).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dismisses once if the trip container switches to the rail during a close", () => {
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    let resize = () => {};
    vi.spyOn(window, "ResizeObserver").mockImplementation(function (callback) {
      return {
        observe(target: Element) {
          if (target.matches(".trip-shell")) resize = () => callback([], this);
        },
        disconnect() {},
        unobserve() {},
      };
    });
    render(<div className="trip-shell"><TripTabBar /></div>);
    const trigger = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(trigger);
    act(resize);
    expect(back).not.toHaveBeenCalled();
    const close = screen.getByRole("button", { name: "Close menu" });
    trigger.style.display = "none";
    act(() => {
      resize();
      expect(back).toHaveBeenCalledOnce();
      fireEvent.click(close);
    });
    expect(back).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not offer a transient menu on the redirect from a trip card", () => {
    navigation.pathname = "/trips/trip-1";
    const view = render(<TripTabBar />);
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    navigation.pathname += "/overview";
    view.rerender(<TripTabBar />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.getByRole("link", { name: "Photos" })).toBeVisible();
  });

  it("drops the sheet on a route change and all navigation when membership is lost", () => {
    const { rerender } = render(<TripTabBar />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    navigation.pathname = "/trips/trip-1/timeline";
    rerender(<TripTabBar />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    navigation.membership = "LEFT";
    rerender(<TripTabBar />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
